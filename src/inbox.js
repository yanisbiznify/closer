// Conversations : SMS (Twilio) et email (Gmail) avec les prospects, dans un seul fil par prospect
const express = require("express");
const config = require("./config");
const { q, getSettings } = require("./db");
const tw = require("./twilio");
const google = require("./google");
const mailer = require("./mailer");
const wa = require("./wa");

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const smsFrom = () => config.twilioSmsFrom || config.twilioCallerId || null;

async function getState() {
  const r = await q(`SELECT value FROM settings WHERE key='inbox'`);
  return r.rows[0] ? r.rows[0].value : {};
}
async function setState(patch) {
  const v = { ...(await getState()), ...patch };
  await q(`INSERT INTO settings (key, value) VALUES ('inbox', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [v]);
  return v;
}

/* ---------- SMS : vérifie le numéro Twilio et branche la réception ---------- */
let smsSetup = null, smsCheckedAt = 0;
function ensureSms(force = false) {
  if (!tw.enabled()) return Promise.resolve({ ready: false, reason: "Twilio n'est pas configuré" });
  // un échec est revérifié au plus toutes les 10 minutes (ou sur demande)
  if (smsSetup && !force && Date.now() - smsCheckedAt < 10 * 60 * 1000) return smsSetup;
  smsCheckedAt = Date.now();
  smsSetup = (async () => {
    const from = tw.normalizePhone(smsFrom()) || smsFrom();
    const base = tw.publicUrl();
    let st;
    try {
      const nums = await tw.client().incomingPhoneNumbers.list({ phoneNumber: from, limit: 1 });
      const n = nums[0];
      if (!n) st = { ready: false, from, reason: `Le numéro ${from} n'est pas un numéro Twilio de ton compte : il sert à appeler, pas à envoyer des SMS. Achète un numéro compatible SMS dans Twilio et mets-le dans TWILIO_SMS_FROM.` };
      else if (!(n.capabilities && (n.capabilities.sms || n.capabilities.SMS))) st = { ready: false, from, reason: `Le numéro ${from} ne peut pas envoyer de SMS. Prends un numéro mobile compatible SMS dans Twilio et mets-le dans TWILIO_SMS_FROM.` };
      else {
        if (base) {
          const smsUrl = `${base}/api/twilio/sms`;
          if (n.smsUrl !== smsUrl) await tw.client().incomingPhoneNumbers(n.sid).update({ smsUrl, smsMethod: "POST" });
        }
        st = { ready: true, from, reason: null };
      }
    } catch (e) {
      st = { ready: false, from, reason: "Twilio : " + e.message };
    }
    await setState({ sms: st });
    if (st.ready) smsCheckedAt = Infinity;
    return st;
  })();
  return smsSetup;
}

const resendOn = () => !!(config.resendApiKey && config.emailFrom);

// Envoi : Resend (adresse pro) si configuré, sinon Gmail. Réception : toujours via Gmail.
async function emailStatus() {
  const g = await google.status();
  const gmailReady = g.configured && g.connected && g.gmail;
  const receive = gmailReady
    ? { ready: true, reason: null }
    : { ready: false, reason: !g.configured ? "Google n'est pas configuré dans Railway" : !g.connected ? "Connecte ton compte Google pour recevoir les réponses" : "Autorise Gmail pour recevoir les réponses : reconnecte ton compte Google une fois" };
  if (resendOn()) return { ready: true, via: "resend", connected: g.connected, from: config.emailFrom, gmail: g.email || null, receive, reason: null };
  if (!g.configured) return { ready: false, connected: false, receive, reason: "Google n'est pas configuré dans Railway" };
  if (!g.connected) return { ready: false, connected: false, receive, reason: "Connecte ton compte Google pour envoyer des emails" };
  if (!g.gmail) return { ready: false, connected: true, from: g.email, receive, reason: "Autorise Gmail : reconnecte ton compte Google une fois" };
  return { ready: true, via: "gmail", connected: true, from: g.email, gmail: g.email, receive, reason: null };
}

/* ---------- Prospects : retrouver qui écrit ---------- */
async function leadByPhone(phone) {
  const r = await q(`SELECT id FROM leads WHERE phone=$1 ORDER BY updated_at DESC NULLS LAST, id DESC LIMIT 1`, [phone]);
  return r.rows[0] ? r.rows[0].id : null;
}
async function inboundList() {
  const ex = await q(`SELECT id FROM lists WHERE source='manuel' AND name='Contacts entrants' LIMIT 1`);
  return ex.rows[0] ? ex.rows[0].id : (await q(`INSERT INTO lists (name, source) VALUES ('Contacts entrants','manuel') RETURNING id`)).rows[0].id;
}

/* ---------- Envoi ---------- */
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const encWord = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const wrap76 = (s) => s.replace(/.{1,76}/g, "$&\r\n");

async function sendSms(lead, body) {
  const st = await ensureSms();
  if (!st.ready) throw new Error(st.reason);
  if (!lead.phone) throw new Error("Ce prospect n'a pas de numéro");
  const base = tw.publicUrl();
  const m = await tw.client().messages.create({ from: st.from, to: lead.phone, body, ...(base ? { statusCallback: `${base}/api/twilio/sms-status` } : {}) });
  const r = await q(`INSERT INTO messages (lead_id, channel, direction, address, body, status, external_id, read_at) VALUES ($1,'sms','out',$2,$3,$4,$5,now()) RETURNING *`,
    [lead.id, lead.phone, body, m.status || "queued", m.sid]);
  return r.rows[0];
}

/* ---------- WhatsApp (API officielle via Twilio) ---------- */
const WA_WINDOW = 24 * 3600 * 1000; // WhatsApp autorise le texte libre 24 h après le dernier message du prospect
const waFrom = () => tw.normalizePhone(config.twilioWhatsappFrom);
const waHook = () => { const b = tw.publicUrl(); return b ? `${b}/api/twilio/whatsapp` : null; };
let waTpl = null;
async function waTemplateText() {
  if (!config.twilioWhatsappTemplate) return null;
  if (waTpl && waTpl.sid === config.twilioWhatsappTemplate) return waTpl.text;
  let text = null;
  try { const c = await tw.client().content.v1.contents(config.twilioWhatsappTemplate).fetch(); const t = c.types || {}; text = ((t["twilio/text"] || t["twilio/quick-reply"] || t["twilio/call-to-action"] || {}).body) || null; } catch {}
  waTpl = { sid: config.twilioWhatsappTemplate, text };
  return text;
}
async function waStatus() {
  const hook = waHook();
  const conn = wa.status();
  if (wa.isOpen()) return { ready: true, via: "qr", free: true, number: conn.me, connection: conn.state, template: false };
  if (!tw.enabled() || !waFrom()) return { ready: false, setup: true, via: "qr", connection: conn.state, error: conn.error, reason: conn.state === "connecting" ? "Connexion à WhatsApp en cours…" : "Connecte ton WhatsApp Business : scanne le QR code avec ton téléphone", hook };
  return { ready: true, via: "twilio", from: waFrom(), hook, connection: conn.state, template: !!config.twilioWhatsappTemplate, templateText: await waTemplateText() };
}
const WA_ERR = { 63003: "Ce numéro n'est pas sur WhatsApp", 63016: "Hors fenêtre de 24 h : envoie d'abord ton modèle approuvé", 63024: "Numéro WhatsApp invalide", 63049: "Meta n'a pas livré ce message (limite de messages marketing atteinte pour ce contact)", 63018: "Limite d'envoi WhatsApp atteinte, réessaie plus tard", 63032: "Ce contact ne peut pas recevoir de messages WhatsApp d'entreprise" };

async function sendWhatsapp(lead, body) {
  if (wa.isOpen()) return wa.sendText(lead, body);
  const st = await waStatus();
  if (!st.ready) throw new Error(st.reason);
  const to = tw.normalizePhone(lead.phone);
  if (!to) throw new Error("Ce prospect n'a pas de numéro valide");
  const lastIn = (await q(`SELECT created_at FROM messages WHERE lead_id=$1 AND channel='whatsapp' AND direction='in' ORDER BY created_at DESC LIMIT 1`, [lead.id])).rows[0];
  const open = !!lastIn && Date.now() - new Date(lastIn.created_at).getTime() < WA_WINDOW;
  const base = tw.publicUrl();
  const params = { from: `whatsapp:${st.from}`, to: `whatsapp:${to}`, ...(base ? { statusCallback: `${base}/api/twilio/sms-status` } : {}) };
  let shown = body;
  if (open) params.body = body;
  else {
    if (!config.twilioWhatsappTemplate) throw new Error("Pour écrire en premier, WhatsApp impose un modèle approuvé par Meta. Crée-le chez Twilio (Content Template Builder) puis ajoute son identifiant dans Railway (TWILIO_WHATSAPP_TEMPLATE_SID).");
    const first = lead.first_name || String(lead.name || "").split(" ")[0] || "";
    params.contentSid = config.twilioWhatsappTemplate;
    params.contentVariables = JSON.stringify({ 1: first });
    const t = await waTemplateText();
    shown = t ? t.replace(/\{\{\s*1\s*\}\}/g, first).replace(/Bonjour ,/g, "Bonjour,") : "[Modèle WhatsApp envoyé]";
  }
  let m;
  try { m = await tw.client().messages.create(params); }
  catch (e) { throw new Error(WA_ERR[e.code] || e.message); }
  const r = await q(`INSERT INTO messages (lead_id, channel, direction, address, body, status, external_id, read_at) VALUES ($1,'whatsapp','out',$2,$3,$4,$5,now()) RETURNING *`,
    [lead.id, to, shown, m.status || "queued", m.sid]);
  return r.rows[0];
}

async function sendEmail(lead, subject, body, { html } = {}) {
  const st = await emailStatus();
  if (!st.ready) throw new Error(st.reason);
  if (!lead.email) throw new Error("Ce prospect n'a pas d'email");
  // On répond dans le même fil que le dernier email échangé
  const last = (await q(`SELECT thread_id, mid_header, subject FROM messages WHERE lead_id=$1 AND channel='email' ORDER BY created_at DESC LIMIT 1`, [lead.id])).rows[0];
  const lastIn = (await q(`SELECT mid_header FROM messages WHERE lead_id=$1 AND channel='email' AND direction='in' AND mid_header IS NOT NULL ORDER BY created_at DESC LIMIT 1`, [lead.id])).rows[0];
  if (!subject) subject = last && last.subject ? (/^re\s*:/i.test(last.subject) ? last.subject : "Re: " + last.subject) : "Biznify";
  const s = await getSettings();
  const fromName = `${s.prenom || "Yanis"} de Biznify`;

  if (st.via === "resend") {
    const mid = `<closer.${Date.now()}.${Math.random().toString(36).slice(2, 10)}@${String(config.emailFrom).split("@")[1]}>`;
    const headers = { "Message-ID": mid };
    if (lastIn && lastIn.mid_header) { headers["In-Reply-To"] = lastIn.mid_header; headers["References"] = lastIn.mid_header; }
    const r0 = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${config.resendApiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `${fromName} <${config.emailFrom}>`, to: [lead.email], subject, text: body, ...(html ? { html } : {}), reply_to: config.emailFrom, headers }),
    });
    const j = await r0.json().catch(() => ({}));
    if (!r0.ok) throw new Error(`Resend : ${j.message || j.error || r0.status}`);
    const r = await q(`INSERT INTO messages (lead_id, channel, direction, address, subject, body, status, external_id, thread_id, mid_header, read_at)
                       VALUES ($1,'email','out',$2,$3,$4,'sent',$5,$6,$7,now()) RETURNING *`,
      [lead.id, lead.email, subject, body, "rs_" + j.id, last && last.thread_id ? last.thread_id : null, mid]);
    return r.rows[0];
  }

  const bnd = "closer_" + Date.now().toString(36);
  const headers = [
    `From: ${encWord(fromName)} <${st.from}>`,
    `To: ${lead.email}`,
    `Subject: ${encWord(subject)}`,
    "MIME-Version: 1.0",
    ...(html ? [`Content-Type: multipart/alternative; boundary="${bnd}"`] : ["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64"]),
  ];
  if (lastIn && lastIn.mid_header) headers.push(`In-Reply-To: ${lastIn.mid_header}`, `References: ${lastIn.mid_header}`);
  const textPart = wrap76(b64(body.replace(/\r?\n/g, "\r\n")));
  const raw = headers.join("\r\n") + "\r\n\r\n" + (html
    ? `--${bnd}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${textPart}\r\n--${bnd}\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64(html))}\r\n--${bnd}--`
    : textPart);
  const sent = await google.gmail("/messages/send", { method: "POST", body: { raw: Buffer.from(raw).toString("base64url"), ...(last && last.thread_id ? { threadId: last.thread_id } : {}) } });
  let mid = null;
  try { const full = await google.gmail(`/messages/${sent.id}`, { query: { format: "metadata", metadataHeaders: "Message-ID" } }); mid = header(full.payload, "Message-ID"); } catch {}
  const r = await q(`INSERT INTO messages (lead_id, channel, direction, address, subject, body, status, external_id, thread_id, mid_header, read_at)
                     VALUES ($1,'email','out',$2,$3,$4,'sent',$5,$6,$7,now()) RETURNING *`,
    [lead.id, lead.email, subject, body, sent.id, sent.threadId || null, mid]);
  return r.rows[0];
}

/* ---------- Réception des emails (Gmail, toutes les 2 minutes) ---------- */
const header = (payload, name) => ((payload && payload.headers) || []).find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || null;
const decode = (d) => Buffer.from(String(d || "").replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
function textOf(payload) {
  let plain = null, html = null;
  (function walk(p) {
    if (!p) return;
    if (p.mimeType === "text/plain" && p.body && p.body.data && plain == null) plain = decode(p.body.data);
    else if (p.mimeType === "text/html" && p.body && p.body.data && html == null) html = decode(p.body.data);
    (p.parts || []).forEach(walk);
  })(payload);
  let t = plain != null ? plain : (html || "").replace(/<(br|\/p|\/div)[^>]*>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  // On retire le message cité dans la réponse
  const lines = t.replace(/\r/g, "").split("\n");
  const cut = lines.findIndex((l) => /^(Le .+a écrit ?:|On .+wrote:|-{2,} ?(Original|Message d'origine)|De ?: .+@)/i.test(l.trim()) || /^>/.test(l));
  return (cut > 0 ? lines.slice(0, cut) : lines).join("\n").trim();
}
const emailAddr = (from) => ((/<([^>]+)>/.exec(from || "") || [])[1] || from || "").trim().toLowerCase();

let syncing = false;
async function syncEmail() {
  if (syncing) return { added: 0 };
  syncing = true;
  try {
    const st = await emailStatus();
    if (!st.receive.ready) return { added: 0 };
    const mine = [st.from, st.gmail].filter(Boolean).map((x) => String(x).toLowerCase());
    const state = await getState();
    const since = state.gmailAfter || Math.floor(Date.now() / 1000) - 3 * 86400;
    const startedAt = Math.floor(Date.now() / 1000);
    let added = 0, pageToken;
    for (let i = 0; i < 5; i++) {
      const list = await google.gmail("/messages", { query: { q: `in:inbox after:${since - 300}`, maxResults: "100", ...(pageToken ? { pageToken } : {}) } });
      const ids = (list.messages || []).map((m) => m.id);
      if (ids.length) {
        const known = new Set((await q(`SELECT external_id FROM messages WHERE external_id = ANY($1)`, [ids])).rows.map((r) => r.external_id));
        for (const id of ids.filter((x) => !known.has(x))) {
          const m = await google.gmail(`/messages/${id}`, { query: { format: "full" } });
          const from = emailAddr(header(m.payload, "From"));
          if (!from || mine.includes(from)) continue;
          const lead = (await q(`SELECT id FROM leads WHERE lower(email)=$1 ORDER BY updated_at DESC NULLS LAST LIMIT 1`, [from])).rows[0];
          if (!lead) continue; // seuls les emails de tes prospects entrent dans CLOSER PRO
          const ins = await q(
            `INSERT INTO messages (lead_id, channel, direction, address, subject, body, status, external_id, thread_id, mid_header, created_at)
             VALUES ($1,'email','in',$2,$3,$4,'received',$5,$6,$7, to_timestamp($8::double precision / 1000)) ON CONFLICT (external_id) DO NOTHING RETURNING id`,
            [lead.id, from, header(m.payload, "Subject"), textOf(m.payload) || m.snippet || "", m.id, m.threadId, header(m.payload, "Message-ID"), Number(m.internalDate) || Date.now()]
          );
          if (ins.rows[0]) {
            added++; await q(`UPDATE leads SET updated_at=now() WHERE id=$1`, [lead.id]);
            const full = (await q(`SELECT * FROM leads WHERE id=$1`, [lead.id])).rows[0];
            const txt = textOf(m.payload) || m.snippet || "";
            if (full) mailer.fire(() => mailer.replyReceived(full, "email", txt));
            if (full) require("./activity").log("reply", { leadId: full.id, title: `${full.company || [full.first_name, full.last_name].filter(Boolean).join(" ") || full.name || "Un prospect"} t'a répondu par email`, detail: String(txt).slice(0, 140) });
          }
        }
      }
      pageToken = list.nextPageToken;
      if (!pageToken) break;
    }
    await setState({ gmailAfter: startedAt, gmailError: null });
    return { added };
  } catch (e) {
    await setState({ gmailError: e.message }).catch(() => {});
    throw e;
  } finally { syncing = false; }
}

function start() {
  setTimeout(() => { ensureSms().catch(() => {}); syncEmail().catch((e) => console.warn("Gmail :", e.message)); }, 8000);
  setInterval(() => syncEmail().catch((e) => console.warn("Gmail :", e.message)), 2 * 60 * 1000);
}

/* ---------- Réception WhatsApp (Twilio ou QR) ---------- */
async function ingestWhatsapp({ from, name, body, extId, media, outgoing, at, silent }) {
  let leadId = await leadByPhone(from);
  if (!leadId) {
    if (outgoing) return; // message perso envoyé depuis ton téléphone à quelqu'un qui n'est pas un prospect
    const r = await q(`INSERT INTO leads (list_id, name, phone, source, stage, stage_at) VALUES ($1,$2,$3,'whatsapp entrant','nouveau',now()) RETURNING id`, [await inboundList(), String(name || "").slice(0, 120) || from, from]);
    leadId = r.rows[0].id;
  }
  const ins = await q(`INSERT INTO messages (lead_id, channel, direction, address, body, status, external_id, read_at, media_id, media_type, media_mime, media_name, media_secs, created_at)
    VALUES ($1,'whatsapp',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,COALESCE($13, now())) ON CONFLICT (external_id) DO NOTHING RETURNING id`,
    [leadId, outgoing ? "out" : "in", from, body, outgoing ? "sent" : "received", extId, outgoing ? new Date() : null,
     media ? media.id : null, media ? media.type : null, media ? media.mime : null, media ? media.name : null, media ? media.secs : null, at || null]);
  if (ins.rows.length && outgoing && !silent) require("./agent").humanTook(leadId);
  if (!ins.rows.length || outgoing || silent) return;
  await q(`UPDATE leads SET updated_at=now() WHERE id=$1`, [leadId]);
  const lead = (await q(`SELECT * FROM leads WHERE id=$1`, [leadId])).rows[0];
  if (lead && (await require("./agent").onInbound(lead, body))) return; // l'agent IA s'en occupe : pas de notification à chaque message
  if (lead) {
    const label = { image: "📷 Photo", video: "🎥 Vidéo", voice: "🎤 Message vocal", audio: "🎵 Audio", document: "📄 Document", sticker: "Sticker" }[media && media.type] || "";
    const preview = [label, body].filter(Boolean).join(" ") || "[Message]";
    require("./activity").log("reply", { leadId: lead.id, title: `${lead.company || [lead.first_name, lead.last_name].filter(Boolean).join(" ") || lead.name || "Un prospect"} t'a répondu par WhatsApp`, detail: preview.slice(0, 200) });
  }
}

/* ---------- Webhooks Twilio SMS ---------- */
const hooks = express.Router();
hooks.use(express.urlencoded({ extended: false }));
hooks.post("/sms", wrap(async (req, res) => {
  res.type("text/xml");
  if (!tw.validRequest(req)) return res.status(403).send("<Response/>");
  const from = tw.normalizePhone(req.body.From) || req.body.From;
  let body = String(req.body.Body || "");
  const media = Number(req.body.NumMedia || 0);
  if (media) body += (body ? "\n" : "") + `[${media} pièce${media > 1 ? "s" : ""} jointe${media > 1 ? "s" : ""} (MMS)]`;
  let leadId = await leadByPhone(from);
  if (!leadId) {
    const r = await q(`INSERT INTO leads (list_id, name, phone, source, stage, stage_at) VALUES ($1,$2,$3,'sms entrant','nouveau',now()) RETURNING id`, [await inboundList(), "Nouveau contact", from]);
    leadId = r.rows[0].id;
  }
  await q(`INSERT INTO messages (lead_id, channel, direction, address, body, status, external_id) VALUES ($1,'sms','in',$2,$3,'received',$4) ON CONFLICT (external_id) DO NOTHING`,
    [leadId, from, body, req.body.MessageSid || null]);
  await q(`UPDATE leads SET updated_at=now() WHERE id=$1`, [leadId]);
  { const lead = (await q(`SELECT * FROM leads WHERE id=$1`, [leadId])).rows[0]; if (lead) { mailer.fire(() => mailer.replyReceived(lead, "sms", body)); require("./activity").log("reply", { leadId: lead.id, title: `${lead.company || [lead.first_name, lead.last_name].filter(Boolean).join(" ") || lead.name || "Un prospect"} t'a répondu par SMS`, detail: String(body || "").slice(0, 140) }); } }
  res.send("<Response/>");
}));
hooks.post("/whatsapp", wrap(async (req, res) => {
  res.type("text/xml");
  if (!tw.validRequest(req)) return res.status(403).send("<Response/>");
  const from = tw.normalizePhone(String(req.body.From || "").replace(/^whatsapp:/, "")) || String(req.body.From || "").replace(/^whatsapp:/, "");
  let body = String(req.body.Body || "");
  const media = Number(req.body.NumMedia || 0);
  if (media) body += (body ? "\n" : "") + `[${media} pièce${media > 1 ? "s" : ""} jointe${media > 1 ? "s" : ""} : à ouvrir dans WhatsApp]`;
  if (req.body.Latitude) body += (body ? "\n" : "") + `[Position partagée : https://maps.google.com/?q=${req.body.Latitude},${req.body.Longitude}]`;
  await ingestWhatsapp({ from, name: String(req.body.ProfileName || ""), body: body || "[Message vide]", extId: req.body.MessageSid || null });
  res.send("<Response/>");
}));
hooks.post("/sms-status", wrap(async (req, res) => {
  if (!tw.validRequest(req)) return res.status(403).end();
  const st = String(req.body.MessageStatus || "");
  const err = req.body.ErrorCode ? (WA_ERR[req.body.ErrorCode] || `Erreur Twilio ${req.body.ErrorCode}`) : null;
  await q(`UPDATE messages SET status=$2, error=COALESCE($3, error) WHERE external_id=$1`, [req.body.MessageSid, st, err]);
  res.status(204).end();
}));

/* ---------- API ---------- */
const api = express.Router();

api.get("/inbox/status", wrap(async (req, res) => {
  const [sms, email, state, unread, wa] = await Promise.all([
    tw.enabled() ? ensureSms(req.query.refresh === "1") : { ready: false, reason: "Ajoute tes identifiants Twilio dans Railway" },
    emailStatus(), getState(),
    q(`SELECT count(*)::int AS n FROM messages WHERE direction='in' AND read_at IS NULL`),
    waStatus(),
  ]);
  res.json({ sms, wa, email: { ...email, error: state.gmailError || null }, unread: unread.rows[0].n });
}));

api.get("/conversations", wrap(async (req, res) => {
  const term = String(req.query.q || "").trim().toLowerCase();
  const r = await q(
    `SELECT l.id, l.name, l.first_name, l.last_name, l.company, l.phone, l.email, l.stage,
            m.channel AS last_channel, m.direction AS last_direction, m.body AS last_body, m.subject AS last_subject, m.media_type AS last_media, m.created_at AS last_at, m.status AS last_status,
            (SELECT count(*) FROM messages u WHERE u.lead_id=l.id AND u.direction='in' AND u.read_at IS NULL)::int AS unread
       FROM leads l
       JOIN LATERAL (SELECT * FROM messages x WHERE x.lead_id=l.id ORDER BY x.created_at DESC LIMIT 1) m ON true
      WHERE ($1 = '' OR lower(concat_ws(' ', l.name, l.first_name, l.last_name, l.company, l.phone, l.email)) LIKE '%' || $1 || '%')
        AND ($2 <> 'unread' OR EXISTS (SELECT 1 FROM messages u WHERE u.lead_id=l.id AND u.direction='in' AND u.read_at IS NULL))
        AND ($3 = 'all' OR EXISTS (SELECT 1 FROM messages c WHERE c.lead_id=l.id AND c.channel=$3))
      ORDER BY m.created_at DESC LIMIT 300`,
    [term, req.query.filter === "unread" ? "unread" : "all", ["sms", "email", "whatsapp"].includes(req.query.channel) ? req.query.channel : "all"]
  );
  res.json({ conversations: r.rows });
}));

api.get("/conversations/:leadId", wrap(async (req, res) => {
  const l = (await q(`SELECT l.*, li.name AS list_name FROM leads l LEFT JOIN lists li ON li.id=l.list_id WHERE l.id=$1`, [req.params.leadId])).rows[0];
  if (!l) return res.status(404).json({ error: "Prospect introuvable" });
  const m = await q(`SELECT id, channel, direction, address, subject, body, status, error, created_at, read_at, media_id, media_type, media_mime, media_name, media_secs, media_text FROM messages WHERE lead_id=$1 ORDER BY created_at ASC LIMIT 500`, [l.id]);
  if (req.query.markRead !== "0") await q(`UPDATE messages SET read_at=now() WHERE lead_id=$1 AND direction='in' AND read_at IS NULL`, [l.id]);
  res.json({ lead: l, messages: m.rows });
}));

api.post("/conversations/:leadId/send", wrap(async (req, res) => {
  const l = (await q(`SELECT * FROM leads WHERE id=$1`, [req.params.leadId])).rows[0];
  if (!l) return res.status(404).json({ error: "Prospect introuvable" });
  const channel = req.body && req.body.channel;
  const body = String((req.body && req.body.body) || "").trim();
  if (!body) return res.status(400).json({ error: "Écris un message" });
  try {
    let msg;
    if (channel === "sms") {
      if (body.length > 1500) return res.status(400).json({ error: "SMS trop long (1 500 caractères max)" });
      msg = await sendSms(l, body);
    } else if (channel === "whatsapp") {
      if (body.length > 4000) return res.status(400).json({ error: "Message trop long (4 000 caractères max)" });
      msg = await sendWhatsapp(l, body);
      require("./agent").humanTook(l.id);
    } else if (channel === "email") {
      msg = await sendEmail(l, String(req.body.subject || "").trim().slice(0, 200), body.slice(0, 20000));
    } else return res.status(400).json({ error: "Canal inconnu" });
    await q(`UPDATE leads SET updated_at=now() WHERE id=$1`, [l.id]);
    res.json({ message: msg });
  } catch (e) { res.status(e.code === "gmail_scope" ? 409 : 502).json({ error: e.message }); }
}));

api.post("/inbox/sync", wrap(async (req, res) => {
  try { res.json(await syncEmail()); } catch (e) { res.status(502).json({ error: e.message }); }
}));

module.exports = { api, hooks, ingestWhatsapp, start, sendSms, sendWhatsapp, sendEmail, emailStatus, ensureSms, waStatus };
