// WhatsApp Business relié par QR code (comme WhatsApp Web) : texte, photos, vidéos, vocaux, documents.
// La session est gardée en base pour survivre aux redéploiements.
const express = require("express");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { q } = require("./db");
const tw = require("./twilio");
const config = require("./config");

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const MAX_MEDIA = 40 * 1024 * 1024;

let B = null; // module Baileys (ESM, chargé à la demande)
let LOG = null;
let sock = null;
const S = { state: "off", qr: null, me: null, error: null, since: null };
let starting = false, stopped = false, retryTimer = null, retries = 0;
const sentIds = new Set();
let ready = false;

async function ensureTables() {
  if (ready) return;
  await q(`CREATE TABLE IF NOT EXISTS wa_auth (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  await q(`CREATE TABLE IF NOT EXISTS wa_media (id SERIAL PRIMARY KEY, data BYTEA NOT NULL, mime TEXT, name TEXT, size INTEGER, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  ready = true;
}

/* ---------- Session Baileys stockée dans Postgres ---------- */
async function dbAuthState() {
  const { BufferJSON, initAuthCreds, proto } = B;
  const read = async (k) => { const r = await q(`SELECT value FROM wa_auth WHERE key=$1`, [k]); return r.rows[0] ? JSON.parse(r.rows[0].value, BufferJSON.reviver) : null; };
  const write = (k, v) => q(`INSERT INTO wa_auth (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [k, JSON.stringify(v, BufferJSON.replacer)]);
  const del = (k) => q(`DELETE FROM wa_auth WHERE key=$1`, [k]);
  const creds = (await read("creds")) || initAuthCreds();
  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const out = {};
          await Promise.all(ids.map(async (id) => {
            let v = await read(`${type}-${id}`);
            if (type === "app-state-sync-key" && v && proto && proto.Message && proto.Message.AppStateSyncKeyData) v = proto.Message.AppStateSyncKeyData.fromObject(v);
            out[id] = v;
          }));
          return out;
        },
        set: async (data) => {
          const jobs = [];
          for (const cat in data) for (const id in data[cat]) { const v = data[cat][id]; jobs.push(v ? write(`${cat}-${id}`, v) : del(`${cat}-${id}`)); }
          await Promise.all(jobs);
        },
      },
    },
    saveCreds: () => write("creds", creds),
  };
}

const digits = (s) => String(s || "").replace(/\D/g, "");
const jidOf = (phone) => { const n = tw.normalizePhone(phone); return n ? digits(n) + "@s.whatsapp.net" : null; };

function unwrap(m) {
  let c = m && m.message;
  for (let i = 0; c && i < 5; i++) {
    const w = c.ephemeralMessage || c.viewOnceMessage || c.viewOnceMessageV2 || c.viewOnceMessageV2Extension || c.documentWithCaptionMessage || c.editedMessage;
    if (!w) break; c = w.message;
  }
  return c || null;
}

// Résout le numéro de téléphone de l'expéditeur (WhatsApp utilise parfois des identifiants "@lid")
async function phoneOf(key) {
  let jid = key.remoteJid || "";
  if (jid.endsWith("@lid")) {
    let alt = key.remoteJidAlt || "";
    if (!alt) { try { alt = (await sock.signalRepository.lidMapping.getPNForLID(jid)) || ""; } catch {} }
    jid = alt;
  }
  if (!jid.endsWith("@s.whatsapp.net")) return null;
  return "+" + digits(jid.split("@")[0].split(":")[0]);
}

async function handleMessage(m, { history } = {}) {
  if (!m.message || !m.key || !m.key.remoteJid) return;
  const rj = m.key.remoteJid;
  if (rj.endsWith("@g.us") || rj === "status@broadcast" || rj.endsWith("@broadcast") || rj.endsWith("@newsletter")) return;
  const c = unwrap(m); if (!c) return;
  if (c.protocolMessage || c.reactionMessage || c.senderKeyDistributionMessage) return;
  const id = m.key.id;
  if (m.key.fromMe && sentIds.has(id)) return; // envoyé par l'app : déjà enregistré
  const from = await phoneOf(m.key); if (!from) return;
  let body = "", media = null;
  if (c.conversation) body = c.conversation;
  else if (c.extendedTextMessage) body = c.extendedTextMessage.text || "";
  else if (c.imageMessage) { body = c.imageMessage.caption || ""; media = { type: "image", node: c.imageMessage }; }
  else if (c.videoMessage) { body = c.videoMessage.caption || ""; media = { type: "video", node: c.videoMessage, secs: c.videoMessage.seconds }; }
  else if (c.audioMessage) { media = { type: c.audioMessage.ptt ? "voice" : "audio", node: c.audioMessage, secs: c.audioMessage.seconds }; }
  else if (c.documentMessage) { body = c.documentMessage.caption || ""; media = { type: "document", node: c.documentMessage, name: c.documentMessage.fileName }; }
  else if (c.stickerMessage) media = { type: "sticker", node: c.stickerMessage };
  else if (c.locationMessage) body = `📍 Position : https://maps.google.com/?q=${c.locationMessage.degreesLatitude},${c.locationMessage.degreesLongitude}`;
  else if (c.contactMessage) body = `👤 Contact partagé : ${c.contactMessage.displayName || ""}`;
  else return;
  let stored = null;
  if (media) {
    try {
      const size = Number(media.node.fileLength || 0);
      if (size && size > MAX_MEDIA) throw new Error("trop lourd");
      const buf = await B.downloadMediaMessage(m, "buffer", {}, { logger: LOG, reuploadRequest: sock.updateMediaMessage });
      let mime = String(media.node.mimetype || "application/octet-stream").split(";")[0], data = buf;
      if ((media.type === "voice" || media.type === "audio") && /ogg|opus/.test(mime)) { const c = await toPlayable(buf); if (c) { data = c; mime = "audio/mp4"; } }
      const r = await q(`INSERT INTO wa_media (data, mime, name, size) VALUES ($1,$2,$3,$4) RETURNING id`, [data, mime, media.name || null, data.length]);
      stored = { id: r.rows[0].id, type: media.type, mime, name: media.name || null, secs: media.secs || null };
      if ((media.type === "voice" || media.type === "audio") && !m.key.fromMe && config.deepgramApiKey) {
        transcribeBuf(buf, mime).then((t) => t && q(`UPDATE messages SET media_text=$2 WHERE external_id=$1`, [id, t])).catch(() => {});
      }
    } catch (e) {
      body = (body ? body + "\n" : "") + "[Pièce jointe non téléchargée : à ouvrir dans WhatsApp]";
    }
  }
  const inbox = require("./inbox");
  await inbox.ingestWhatsapp({
    from, name: m.pushName || "", body, extId: id, media: stored, outgoing: !!m.key.fromMe,
    at: m.messageTimestamp ? new Date(Number(m.messageTimestamp) * 1000) : null, silent: !!history,
  });
}

async function transcribeBuf(buf, mime) {
  if (!config.deepgramApiKey) throw new Error("La transcription n'est pas configurée (DEEPGRAM_API_KEY dans Railway)");
  const p = new URLSearchParams({ model: config.deepgramModel || "nova-3", smart_format: "true", punctuate: "true", detect_language: "true" });
  const res = await fetch("https://api.deepgram.com/v1/listen?" + p, { method: "POST", headers: { Authorization: `Token ${config.deepgramApiKey}`, "Content-Type": mime || "audio/ogg" }, body: buf });
  if (!res.ok) throw new Error("Transcription impossible (" + res.status + ")");
  const j = await res.json();
  const t = j.results && j.results.channels && j.results.channels[0] && j.results.channels[0].alternatives[0] ? j.results.channels[0].alternatives[0].transcript : "";
  return (t || "").trim();
}

const RANK = ["queued", "accepted", "sent", "delivered", "read"];
async function setStatus(id, st) {
  const idx = RANK.indexOf(st);
  if (idx < 0) return;
  await q(`UPDATE messages SET status=$2 WHERE external_id=$1 AND channel='whatsapp' AND COALESCE(array_position($3::text[], status), 0) < $4`, [id, st, RANK, idx + 1]);
}

/* ---------- Connexion ---------- */
async function load() {
  if (B) return B;
  B = await import("@whiskeysockets/baileys");
  LOG = require("pino")({ level: "silent" });
  return B;
}

async function connect() {
  if (starting || stopped) return;
  starting = true;
  try {
    await ensureTables(); await load();
    const { state, saveCreds } = await dbAuthState();
    let version; try { version = (await B.fetchLatestBaileysVersion()).version; } catch {}
    const s = B.makeWASocket({
      auth: state, logger: LOG, version, browser: B.Browsers.macOS("Biznify"),
      markOnlineOnConnect: false, syncFullHistory: false, generateHighQualityLinkPreview: false,
    });
    sock = s;
    S.state = state.creds.registered ? "connecting" : "connecting"; S.error = null;
    s.ev.on("creds.update", () => { saveCreds().catch(() => {}); });
    s.ev.on("connection.update", async (u) => {
      if (s !== sock) return;
      if (u.qr) { S.state = "qr"; try { S.qr = await require("qrcode").toDataURL(u.qr, { margin: 1, width: 320 }); } catch { S.qr = null; } }
      if (u.connection === "open") {
        S.state = "open"; S.qr = null; S.error = null; S.since = Date.now(); retries = 0;
        S.me = s.user ? "+" + digits(String(s.user.id).split(":")[0].split("@")[0]) : null;
      }
      if (u.connection === "close") {
        const code = u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output ? u.lastDisconnect.error.output.statusCode : 0;
        sock = null; S.qr = null;
        if (code === B.DisconnectReason.loggedOut) { S.state = "off"; S.me = null; S.error = "Déconnecté depuis ton téléphone"; await q(`DELETE FROM wa_auth`).catch(() => {}); return; }
        S.state = "connecting";
        const wait = code === B.DisconnectReason.connectionReplaced ? 60000 : Math.min(30000, 2000 * ++retries);
        if (code === B.DisconnectReason.connectionReplaced) S.error = "WhatsApp est ouvert ailleurs avec cette session";
        clearTimeout(retryTimer); retryTimer = setTimeout(() => { starting = false; connect(); }, wait);
      }
    });
    s.ev.on("messages.upsert", async ({ messages, type }) => {
      if (type !== "notify" && type !== "append") return;
      for (const m of messages) { try { await handleMessage(m, { history: type === "append" }); } catch (e) { console.error("WhatsApp message:", e.message); } }
    });
    s.ev.on("messages.update", async (ups) => {
      for (const u of ups) {
        if (!u.key || !u.key.fromMe || !u.update) continue;
        const st = u.update.status; // 2 envoyé, 3 distribué, 4 lu, 5 écouté
        try { if (st === 2) await setStatus(u.key.id, "sent"); else if (st === 3) await setStatus(u.key.id, "delivered"); else if (st >= 4) await setStatus(u.key.id, "read"); } catch {}
      }
    });
    s.ev.on("message-receipt.update", async (ups) => {
      for (const u of ups) { if (u.key && u.key.fromMe && u.receipt) { try { await setStatus(u.key.id, u.receipt.readTimestamp ? "read" : u.receipt.receiptTimestamp ? "delivered" : "sent"); } catch {} } }
    });
  } catch (e) {
    S.state = "off"; S.error = e.message; console.error("WhatsApp :", e.message);
  } finally { starting = false; }
}

async function start() {
  try {
    await ensureTables();
    const r = await q(`SELECT 1 FROM wa_auth WHERE key='creds'`);
    if (r.rows.length) { stopped = false; connect(); }
  } catch (e) { console.error("WhatsApp :", e.message); }
}

async function begin() { // bouton « Connecter » : affiche un QR
  stopped = false;
  if (S.state === "open") return;
  if (!sock && !starting) { S.state = "connecting"; S.error = null; connect(); }
}

async function logout() {
  stopped = true; clearTimeout(retryTimer);
  try { if (sock) await sock.logout(); } catch {}
  try { if (sock) sock.end(undefined); } catch {}
  sock = null; S.state = "off"; S.qr = null; S.me = null;
  await q(`DELETE FROM wa_auth`).catch(() => {});
}

const isOpen = () => S.state === "open" && !!sock;
const status = () => ({ state: S.state, qr: S.qr, me: S.me, error: S.error });

/* ---------- Envoi (file d'attente espacée, pour rester discret) ---------- */
let chain = Promise.resolve();
function queued(fn) {
  const run = chain.then(async () => { const r = await fn(); await new Promise((ok) => setTimeout(ok, 1200 + Math.random() * 2200)); return r; });
  chain = run.catch(() => {});
  return run;
}
async function target(lead) {
  if (!isOpen()) throw new Error("WhatsApp n'est pas connecté : scanne le QR code");
  const jid = jidOf(lead.phone);
  if (!jid) throw new Error("Ce prospect n'a pas de numéro valide");
  let ex; try { ex = await sock.onWhatsApp(jid); } catch {}
  if (ex && ex[0] && ex[0].exists === false) throw new Error("Ce numéro n'est pas sur WhatsApp");
  return { jid: (ex && ex[0] && ex[0].jid) || jid, phone: "+" + digits(jid.split("@")[0]) };
}
async function saveOut(lead, address, body, id, media, byAgent) {
  const r = await q(`INSERT INTO messages (lead_id, channel, direction, address, body, status, external_id, read_at, media_id, media_type, media_mime, media_name, media_secs, by_agent)
    VALUES ($1,'whatsapp','out',$2,$3,'sent',$4,now(),$5,$6,$7,$8,$9,$10) ON CONFLICT (external_id) DO NOTHING RETURNING *`,
    [lead.id, address, body, id, media ? media.id : null, media ? media.type : null, media ? media.mime : null, media ? media.name : null, media ? media.secs : null, !!byAgent]);
  return r.rows[0];
}

async function sendText(lead, text, opts = {}) {
  return queued(async () => {
    const t = await target(lead);
    const id = B.generateMessageID(); sentIds.add(id); setTimeout(() => sentIds.delete(id), 120000);
    await sock.sendMessage(t.jid, { text }, { messageId: id });
    return saveOut(lead, t.phone, text, id, null, opts.byAgent);
  });
}

// Les vocaux WhatsApp sont en ogg/opus, que Safari et l'iPhone ne lisent pas : on garde une copie AAC lisible partout
function toPlayable(buf) {
  return new Promise((ok) => {
    const f = path.join(os.tmpdir(), "wa-" + crypto.randomUUID());
    fs.writeFileSync(f + ".in", buf);
    execFile("ffmpeg", ["-y", "-i", f + ".in", "-vn", "-c:a", "aac", "-b:a", "48k", "-ac", "1", "-movflags", "+faststart", "-f", "mp4", f + ".m4a"], { timeout: 60000 }, (err) => {
      let out = null; if (!err) { try { out = fs.readFileSync(f + ".m4a"); } catch {} }
      for (const x of [f + ".in", f + ".m4a"]) fs.unlink(x, () => {});
      ok(out);
    });
  });
}

function convertVoice(buf, ext) {
  return new Promise((ok) => {
    const f = path.join(os.tmpdir(), "wa-" + crypto.randomUUID());
    fs.writeFileSync(f + "." + ext, buf);
    execFile("ffmpeg", ["-y", "-i", f + "." + ext, "-vn", "-c:a", "libopus", "-b:a", "32k", "-ar", "48000", "-ac", "1", "-f", "ogg", f + ".ogg"], { timeout: 60000 }, (err) => {
      let out = null; if (!err) { try { out = fs.readFileSync(f + ".ogg"); } catch {} }
      for (const x of [f + "." + ext, f + ".ogg"]) fs.unlink(x, () => {});
      ok(out);
    });
  });
}

async function sendMedia(lead, { kind, buffer, mime, name, caption, secs }) {
  if (buffer.length > MAX_MEDIA) throw new Error("Fichier trop lourd (40 Mo max)");
  return queued(async () => {
    const t = await target(lead);
    const id = B.generateMessageID(); sentIds.add(id); setTimeout(() => sentIds.delete(id), 120000);
    const baseMime = String(mime || "application/octet-stream").split(";")[0];
    let content;
    if (kind === "image") content = { image: buffer, caption: caption || undefined, mimetype: baseMime };
    else if (kind === "video") content = { video: buffer, caption: caption || undefined, mimetype: baseMime };
    else if (kind === "voice" || kind === "audio") {
      let out = buffer, mt = baseMime;
      if (kind === "voice" && !/ogg/.test(baseMime)) {
        const conv = await convertVoice(buffer, /mp4|m4a|aac/.test(baseMime) ? "m4a" : "webm");
        if (conv) { out = conv; } else throw new Error("Conversion du vocal impossible sur le serveur");
        mt = "audio/ogg";
      }
      content = { audio: out, ptt: kind === "voice", mimetype: kind === "voice" ? "audio/ogg; codecs=opus" : mt, seconds: secs || undefined };
    } else content = { document: buffer, fileName: name || "fichier", mimetype: baseMime, caption: caption || undefined };
    await sock.sendMessage(t.jid, content, { messageId: id });
    const r = await q(`INSERT INTO wa_media (data, mime, name, size) VALUES ($1,$2,$3,$4) RETURNING id`, [buffer, baseMime, name || null, buffer.length]);
    return saveOut(lead, t.phone, caption || "", id, { id: r.rows[0].id, type: kind, mime: baseMime, name: name || null, secs: secs || null });
  });
}

/* ---------- API ---------- */
const api = express.Router();
api.get("/wa/status", (req, res) => res.json(status()));
api.post("/wa/connect", wrap(async (req, res) => { await begin(); res.json(status()); }));
api.post("/wa/logout", wrap(async (req, res) => { await logout(); res.json({ ok: true }); }));

api.get("/wa/media/:id", wrap(async (req, res) => {
  const r = await q(`SELECT data, mime, name FROM wa_media WHERE id=$1`, [Number(req.params.id) || 0]);
  const m = r.rows[0]; if (!m) return res.status(404).end();
  if (/^audio\/(ogg|opus)/.test(m.mime || "")) {
    const c = await toPlayable(m.data);
    if (c) { m.data = c; m.mime = "audio/mp4"; q(`UPDATE wa_media SET data=$2, mime='audio/mp4', size=$3 WHERE id=$1`, [Number(req.params.id), c, c.length]).catch(() => {}); }
  }
  const buf = m.data, total = buf.length;
  res.set({ "Content-Type": m.mime || "application/octet-stream", "Accept-Ranges": "bytes", "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" });
  const safe = String(m.name || "fichier").replace(/[^\w.\- ]/g, "_");
  const inline = /^(image|video|audio)\//.test(m.mime || "") && !/svg/.test(m.mime);
  res.set("Content-Disposition", `${inline && req.query.dl !== "1" ? "inline" : "attachment"}; filename="${safe}"`);
  const rg = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
  if (rg) {
    let a = rg[1] === "" ? total - Number(rg[2]) : Number(rg[1]), b = rg[1] !== "" && rg[2] !== "" ? Number(rg[2]) : total - 1;
    if (a < 0 || a > b || a >= total) return res.status(416).set("Content-Range", `bytes */${total}`).end();
    b = Math.min(b, total - 1);
    res.status(206).set({ "Content-Range": `bytes ${a}-${b}/${total}`, "Content-Length": b - a + 1 }).end(buf.subarray(a, b + 1));
  } else res.set("Content-Length", total).end(buf);
}));

api.post("/wa/transcribe/:id", wrap(async (req, res) => {
  const m = (await q(`SELECT id, media_id, media_text FROM messages WHERE id=$1 AND channel='whatsapp' AND media_id IS NOT NULL`, [Number(req.params.id) || 0])).rows[0];
  if (!m) return res.status(404).json({ error: "Message introuvable" });
  if (m.media_text) return res.json({ text: m.media_text });
  const med = (await q(`SELECT data, mime FROM wa_media WHERE id=$1`, [m.media_id])).rows[0];
  try {
    const t = await transcribeBuf(med.data, med.mime);
    const text = t || "(aucune parole détectée)";
    await q(`UPDATE messages SET media_text=$2 WHERE id=$1`, [m.id, text]);
    res.json({ text });
  } catch (e) { res.status(502).json({ error: e.message }); }
}));

const dec = (v) => { try { return decodeURIComponent(v || ""); } catch { return ""; } };
api.post("/conversations/:leadId/send-media", express.raw({ type: () => true, limit: "45mb" }), wrap(async (req, res) => {
  const lead = (await q(`SELECT * FROM leads WHERE id=$1`, [req.params.leadId])).rows[0];
  if (!lead) return res.status(404).json({ error: "Prospect introuvable" });
  if (!req.body || !req.body.length) return res.status(400).json({ error: "Fichier vide" });
  const kind = ["image", "video", "audio", "voice", "document"].includes(req.headers["x-kind"]) ? req.headers["x-kind"] : "document";
  try {
    const msg = await sendMedia(lead, {
      kind, buffer: req.body, mime: req.headers["content-type"], name: dec(req.headers["x-name"]).slice(0, 150),
      caption: dec(req.headers["x-caption"]).slice(0, 1000), secs: Math.round(Number(req.headers["x-secs"]) || 0) || null,
    });
    await q(`UPDATE leads SET updated_at=now() WHERE id=$1`, [lead.id]);
    require("./agent").humanTook(lead.id);
    res.json({ message: msg });
  } catch (e) { res.status(502).json({ error: e.message }); }
}));

module.exports = { api, start, isOpen, status, sendText, sendMedia };
