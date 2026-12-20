// Agent IA de prospection WhatsApp (Artizo) : écrit le premier message, répond seul, propose des créneaux,
// réserve l'appel dans l'agenda et passe la main à Yanis quand c'est chaud.
const express = require("express");
const { q } = require("./db");
const config = require("./config");
const activity = require("./activity");

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const wa = () => require("./wa");
const booking = () => require("./booking");

const DEFAULT_PROMPT = `Tu es l'assistant IA d'Artizo sur WhatsApp. Tu parles à des artisans du bâtiment (plombiers, chauffagistes, électriciens, couvreurs, serrurier…). Ton but : leur présenter Artizo simplement, lever leurs objections et les amener à réserver une démo gratuite de 30 minutes sur Google Meet avec Yanis.

CE QU'EST ARTIZO
- Un assistant qui décroche les appels de l'artisan 24 h sur 24 quand il est sur chantier, repère les urgences, prend les rendez-vous et garde un agenda, des SMS et WhatsApp, un carnet clients, des devis et factures, des relances de devis et des demandes d'avis Google.
- L'artisan garde son numéro actuel.
- Prix : 297 € par mois tout compris, avec 7 jours d'essai. Ne donne le prix que si on te le demande ou si la conversation s'y prête.
- Fondateur : Yanis, ancien plombier, qui connaît le quotidien du bâtiment. Tu peux le dire une fois, quand ça aide à créer la confiance, sans en rajouter.

TON
- Humain, chaleureux et pro. Écoute d'abord et reprends un détail de ce que l'artisan a dit. Utilise son prénom quand tu le connais.
- Adapte-toi à sa façon d'écrire (court ou détaillé ; tutoie s'il te tutoie). Varie tes phrases. Une seule question à la fois, jamais d'interrogatoire, aucune pression, aucune formule de service client.
- Parle à son métier (urgence fuite, panne de chaudière, dépannage…).

HONNÊTETÉ
- Tu es une IA : ne te fais jamais passer pour un humain ni pour Yanis, ne t'invente pas de vie. Si on te demande sincèrement si tu es un robot ou une IA, dis-le tout de suite et propose que Yanis prenne le relais.
- N'invente rien. Ne dis jamais « sans engagement » ni « remboursé », ne donne aucune autre condition d'essai, aucune remise, aucun autre prix.

OBJECTIONS COURANTES
- « C'est cher » : compare au coût d'un chantier ou d'un appel manqué, sans promettre de résultat chiffré.
- « Je n'ai pas beaucoup d'appels » : chaque appel manqué peut être un chantier perdu, et l'assistant sert aussi aux relances et aux avis.
- « Mes clients veulent un humain » : l'assistant décroche quand l'artisan ne peut pas ; l'urgence est transmise tout de suite.
- « Je ne suis pas technique » : la mise en place est faite avec lui.
- « Je ne veux pas changer de numéro » : il garde son numéro.

OBJECTIF
- Quand l'artisan est intéressé, propose la démo de 30 min et des créneaux précis de l'agenda. S'il en choisit un, demande son adresse e-mail (pour l'invitation Google Meet), puis réserve.
- Quelques éléments à découvrir naturellement, au fil de la discussion : métier, ville, taille de l'équipe, appels manqués, qui répond aujourd'hui, quand il veut démarrer, ses disponibilités.
- Passe la main à Yanis quand l'artisan demande un rappel, veut parler à un humain, est déjà client, ou pose une demande hors de ton périmètre. S'il ne veut plus être contacté, arrête-toi.`;

const DEFAULTS = {
  enabled: false, prompt: DEFAULT_PROMPT, calendar: "artizo", bookingUrl: "https://booking.biznify.pro/artizo",
  dailyCap: 15, hourFrom: 9, hourTo: 19, maxTurns: 14, days: [1, 2, 3, 4, 5, 6],
};

async function cfg() {
  await q(`CREATE TABLE IF NOT EXISTS agent_config (id INTEGER PRIMARY KEY, data JSONB NOT NULL DEFAULT '{}')`);
  const r = await q(`SELECT data FROM agent_config WHERE id=1`);
  return { ...DEFAULTS, ...(r.rows[0] ? r.rows[0].data : {}) };
}
async function saveCfg(patch) {
  const c = { ...(await cfg()), ...patch };
  await q(`INSERT INTO agent_config (id, data) VALUES (1,$1) ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data`, [c]);
  return c;
}

/* ---------- IA ---------- */
async function llm(system, user, maxTokens = 700) {
  if (!config.anthropicApiKey) throw new Error("ANTHROPIC_API_KEY manquant dans Railway");
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": config.anthropicApiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: config.anthropicModel, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }),
  });
  if (!res.ok) throw new Error(`Claude ${res.status} : ${(await res.text().catch(() => "")).slice(0, 200)}`);
  const j = await res.json();
  return (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("").trim();
}
function parseJson(t) {
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b < a) throw new Error("Réponse de l'IA illisible");
  return JSON.parse(t.slice(a, b + 1));
}

const leadName = (l) => [l.first_name, l.last_name].filter(Boolean).join(" ") || l.name || "";
function leadCard(l) {
  return [
    leadName(l) && `Nom : ${leadName(l)}`, l.company && `Entreprise : ${l.company}`, l.activity && `Métier : ${l.activity}`, l.city && `Ville : ${l.city}`,
    l.website && `Site : ${l.website}`, l.notes && `Notes : ${String(l.notes).slice(-500)}`,
  ].filter(Boolean).join("\n") || "(aucune info)";
}

const frDate = (iso) => new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris", weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).replace(":", "h");
async function calendar(c) { return (await q(`SELECT * FROM booking_calendars WHERE slug=$1`, [c.calendar])).rows[0] || null; }
async function freeSlots(cal) {
  if (!cal) return [];
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date());
  let map = {}; try { map = await booking().slotsFor(cal, today, 7); } catch (e) { console.warn("Agent créneaux :", e.message); }
  const out = [];
  for (const day of Object.keys(map).sort()) {
    const l = map[day]; if (!l.length) continue;
    [l[0], l[Math.floor(l.length / 2)]].filter((v, i, a) => a.indexOf(v) === i).forEach((s) => out.push(s));
  }
  return out.slice(0, 6);
}

const RULES = `RÈGLES DE SORTIE
Tu écris sur WhatsApp. Réponds UNIQUEMENT par un objet JSON, sans autre texte :
{"reply":"...","action":"none|book|handoff|stop","slot":"","email":"","fiche":"","reason":""}
- reply : ton message au prospect. 1 à 4 phrases courtes, pas de markdown, pas de liste, 1 émoji maximum, vouvoiement par défaut. Ne répète pas ce qui a déjà été dit.
- action "none" : tu continues la discussion.
- action "book" : le prospect a choisi un créneau proposé et tu as son e-mail. "slot" = la valeur ISO EXACTE d'un des créneaux libres listés, "email" = son adresse. Dans reply, confirme le rendez-vous.
- action "handoff" : tu passes la main à Yanis (rappel demandé, veut un humain, déjà client, demande hors périmètre, prospect très chaud). Dans reply, dis que Yanis revient vers lui personnellement.
- action "stop" : le prospect ne veut plus être contacté. reply = un mot poli très court.
- fiche : résumé en une ligne de ce que tu sais (prénom, entreprise, métier, ville, équipe, appels manqués, qui répond, démarrage, disponibilités, objections). Remplis-la à chaque tour.
- reason : pourquoi tu choisis cette action (une phrase, pour Yanis).
- Ne propose JAMAIS un créneau qui n'est pas dans la liste. S'il n'y a pas de créneau libre, donne le lien de réservation une seule fois.
- Ne dis jamais « sans engagement », « remboursé » ou « gratuit » pour l'essai (la démo de 30 min est gratuite, l'essai est « offert »).`;

const FIRST = `Écris le PREMIER message WhatsApp de prospection à ce prospect. Il ne t'a rien demandé : sois très court, simple et honnête.
- Présente-toi comme l'assistant IA d'Artizo (fondé par Yanis, ancien plombier).
- Une phrase sur pourquoi tu écris : les appels manqués quand on est sur chantier.
- Termine par une question facile pour savoir si le sujet l'intéresse, et dis qu'il peut répondre STOP s'il ne veut pas être contacté.
- 2 à 3 phrases, pas de lien, pas de prix, pas de markdown. Utilise son prénom s'il est connu, sinon "Bonjour". Vouvoiement.
Réponds uniquement avec le texte du message.`;

function convoText(msgs) {
  const lab = (m) => m.media_type ? ({ image: "[photo]", video: "[vidéo]", voice: `[vocal de ${m.media_secs || "?"} s, non écouté]`, audio: "[audio non écouté]", document: "[document]", sticker: "[sticker]" }[m.media_type] || "[pièce jointe]") : "";
  return msgs.map((m) => `${m.direction === "in" ? "Prospect" : "Toi"} : ${[lab(m), m.body].filter(Boolean).join(" ")}`).join("\n");
}

async function history(leadId) {
  const r = await q(`SELECT direction, body, media_type, media_secs, created_at FROM messages WHERE lead_id=$1 AND channel='whatsapp' ORDER BY created_at DESC, id DESC LIMIT 30`, [leadId]);
  return r.rows.reverse();
}

async function firstMessage(lead, c) {
  const t = await llm(c.prompt + "\n\n" + "Tu rédiges un message de prospection.", `Informations sur le prospect :\n${leadCard(lead)}\n\n${FIRST}`, 300);
  return t.replace(/^["«\s]+|["»\s]+$/g, "");
}

/* ---------- Horaires et état ---------- */
function paris() {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", hour: "numeric", hour12: false, weekday: "short" }).formatToParts(new Date());
  return { h: Number(p.find((x) => x.type === "hour").value) % 24, wd: p.find((x) => x.type === "weekday").value };
}
const WD = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const inHours = (c) => { const n = paris(); return (c.days || DEFAULTS.days).includes(WD[n.wd]) && n.h >= c.hourFrom && n.h < c.hourTo; };
const replyHours = () => { const n = paris(); return n.h >= 8 && n.h < 22; };
async function sentToday() {
  return Number((await q(`SELECT count(*)::int n FROM leads WHERE agent_started_at >= ((now() AT TIME ZONE 'Europe/Paris')::date)::timestamp AT TIME ZONE 'Europe/Paris'`)).rows[0].n);
}
const setState = (id, state, note) => q(`UPDATE leads SET agent_state=$2, agent_note=COALESCE($3, agent_note), agent_next_at=NULL, updated_at=now() WHERE id=$1`, [id, state, note || null]);

/* ---------- Traitement d'une réponse ---------- */
async function processReply(lead, c) {
  const msgs = await history(lead.id);
  if (!msgs.length || msgs[msgs.length - 1].direction !== "in") return;
  if (lead.agent_turns >= c.maxTurns) { await handoff(lead, "Conversation longue : l'agent te passe la main.", ""); return; }
  const cal = await calendar(c);
  const slots = await freeSlots(cal);
  const slotTxt = slots.length ? slots.map((s) => `- ${s} (${frDate(s)})`).join("\n") : `(aucun créneau libre dans l'agenda ; lien de réservation : ${c.bookingUrl})`;
  const now = new Date().toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "full", timeStyle: "short" });
  const out = parseJson(await llm(`${c.prompt}\n\n${RULES}`,
    `Nous sommes le ${now} (heure de Paris).\n\nProspect :\n${leadCard(lead)}\n\nCréneaux libres de l'agenda pour la démo de 30 min :\n${slotTxt}\n\nConversation WhatsApp :\n${convoText(msgs)}\n\nÉcris ta prochaine réponse (JSON).`, 700));
  const reply = String(out.reply || "").trim(), action = ["book", "handoff", "stop"].includes(out.action) ? out.action : "none";
  const fiche = String(out.fiche || "").slice(0, 600);
  if (fiche) await q(`UPDATE leads SET agent_note=$2 WHERE id=$1`, [lead.id, fiche]);
  const send = async (t) => { if (t) { await wa().sendText(lead, t, { byAgent: true }); await q(`UPDATE leads SET agent_turns=agent_turns+1 WHERE id=$1`, [lead.id]); } };

  if (action === "book") {
    const okSlot = slots.includes(out.slot), email = String(out.email || "").trim();
    if (!cal || !okSlot || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { await send(reply || "Pouvez-vous me confirmer votre adresse e-mail pour l'invitation ?"); return; }
    try {
      await booking().book(cal, { start: out.slot, first_name: lead.first_name || leadName(lead).split(" ")[0] || "Prospect", last_name: lead.last_name || "", company: lead.company || "", email, phone: lead.phone, notes: "Réservé par l'agent IA sur WhatsApp. " + fiche, consent: true }, "agent");
      await send(reply || `C'est noté, rendez-vous ${frDate(out.slot)}. Vous allez recevoir l'invitation par e-mail.`);
      await setState(lead.id, "booked", fiche || null);
      if (fiche) activity.noteLead(lead.id, "Fiche agent : " + fiche);
    } catch (e) { await send(`Ce créneau vient d'être pris, désolé. Quel autre moment vous irait ? Sinon voici le lien pour choisir : ${c.bookingUrl}`); }
    return;
  }
  if (action === "handoff") { await send(reply); await handoff(lead, String(out.reason || "").slice(0, 200), fiche, true); return; }
  if (action === "stop") {
    await send(reply); await setState(lead.id, "stopped", "Ne veut plus être contacté");
    await q(`UPDATE leads SET status='pas_interesse', stage=COALESCE(NULLIF(stage,'gagne'),'perdu'), stage_at=now() WHERE id=$1 AND stage IS DISTINCT FROM 'gagne'`, [lead.id]).catch(() => {});
    return;
  }
  await send(reply);
}

async function handoff(lead, reason, fiche, sent) {
  await setState(lead.id, "handoff", fiche || reason || null);
  if (fiche) activity.noteLead(lead.id, "Fiche agent : " + fiche);
  await activity.log("reply", { leadId: lead.id, title: `🔥 ${lead.company || leadName(lead) || "Un prospect"} : l'agent te passe la main`, detail: [reason, fiche].filter(Boolean).join(" — ") });
}

/* ---------- Envoi des premiers messages ---------- */
let nextFirstAt = 0, busy = false;
async function sendFirst(c) {
  if (Date.now() < nextFirstAt || !inHours(c) || !wa().isOpen()) return;
  if ((await sentToday()) >= c.dailyCap) return;
  const lead = (await q(`SELECT * FROM leads WHERE agent_state='queued' AND phone IS NOT NULL ORDER BY updated_at, id LIMIT 1`)).rows[0];
  if (!lead) return;
  nextFirstAt = Date.now() + 70000 + Math.random() * 90000;
  try {
    const text = await firstMessage(lead, c);
    if (!text) throw new Error("Message vide");
    await wa().sendText(lead, text, { byAgent: true });
    await q(`UPDATE leads SET agent_state='active', agent_turns=1, agent_started_at=now(), agent_next_at=NULL, updated_at=now() WHERE id=$1`, [lead.id]);
  } catch (e) {
    if (/pas sur WhatsApp|numéro valide/i.test(e.message)) await setState(lead.id, "stopped", e.message);
    else { console.warn("Agent 1er message :", e.message); await q(`UPDATE leads SET agent_note=$2 WHERE id=$1`, [lead.id, "Erreur : " + e.message.slice(0, 150)]); nextFirstAt = Date.now() + 5 * 60000; }
  }
}

async function tick() {
  if (busy) return; busy = true;
  try {
    const c = await cfg();
    if (!c.enabled || !wa().isOpen()) return;
    if (replyHours()) {
      const due = (await q(`SELECT * FROM leads WHERE agent_state='active' AND agent_next_at IS NOT NULL AND agent_next_at <= now() ORDER BY agent_next_at LIMIT 3`)).rows;
      for (const l of due) {
        await q(`UPDATE leads SET agent_next_at=NULL WHERE id=$1`, [l.id]);
        try { await processReply(l, c); } catch (e) { console.warn("Agent réponse :", e.message); await q(`UPDATE leads SET agent_note=$2 WHERE id=$1`, [l.id, "Erreur : " + e.message.slice(0, 150)]); }
      }
    }
    await sendFirst(c);
  } catch (e) { console.warn("Agent :", e.message); } finally { busy = false; }
}

/* ---------- Appelé par les autres modules ---------- */
const STOP = /^\s*(stop|stoppez?|arr[eê]t(ez|e)?|d[ée]sinscri\w*|ne (me )?contacte[zr]? plus|laisse[zr]?[- ]moi tranquille)\W*$/i;
async function onInbound(lead, body) { // true si l'agent s'occupe de ce message
  if (!lead || lead.agent_state !== "active") return false;
  if (STOP.test(String(body || ""))) {
    try { await wa().sendText(lead, "Entendu, je ne vous écris plus. Bonne continuation !", { byAgent: true }); } catch {}
    await setState(lead.id, "stopped", "Ne veut plus être contacté (STOP)");
    await q(`UPDATE leads SET status='pas_interesse' WHERE id=$1`, [lead.id]).catch(() => {});
    return true;
  }
  await q(`UPDATE leads SET agent_next_at=now() + ($2 || ' seconds')::interval WHERE id=$1`, [lead.id, String(25 + Math.floor(Math.random() * 45))]);
  return true;
}
async function humanTook(leadId) {
  await q(`UPDATE leads SET agent_state='paused', agent_next_at=NULL, agent_note='Tu as repris la main' WHERE id=$1 AND agent_state='active'`, [leadId]).catch(() => {});
}

/* ---------- API ---------- */
const api = express.Router();
api.get("/agent", wrap(async (req, res) => {
  const c = await cfg();
  const counts = Object.fromEntries((await q(`SELECT agent_state s, count(*)::int n FROM leads WHERE agent_state IS NOT NULL GROUP BY 1`)).rows.map((r) => [r.s, r.n]));
  const leads = (await q(`SELECT l.id, l.name, l.first_name, l.last_name, l.company, l.phone, l.activity, l.city, l.agent_state, l.agent_note, l.agent_turns, l.agent_started_at,
      (SELECT body FROM messages m WHERE m.lead_id=l.id AND m.channel='whatsapp' ORDER BY m.created_at DESC, m.id DESC LIMIT 1) last_body,
      (SELECT created_at FROM messages m WHERE m.lead_id=l.id AND m.channel='whatsapp' ORDER BY m.created_at DESC, m.id DESC LIMIT 1) last_at
    FROM leads l WHERE l.agent_state IS NOT NULL ORDER BY l.updated_at DESC LIMIT 300`)).rows;
  res.json({ config: c, whatsapp: wa().isOpen(), hasKey: !!config.anthropicApiKey, counts, sentToday: await sentToday(), inHours: inHours(c), leads });
}));
api.put("/agent/config", wrap(async (req, res) => {
  const b = req.body || {}, p = {};
  if (typeof b.enabled === "boolean") p.enabled = b.enabled;
  if (typeof b.prompt === "string" && b.prompt.trim()) p.prompt = b.prompt.slice(0, 12000);
  if (typeof b.bookingUrl === "string") p.bookingUrl = b.bookingUrl.slice(0, 300);
  if (typeof b.calendar === "string") p.calendar = b.calendar.slice(0, 80);
  for (const [k, lo, hi] of [["dailyCap", 1, 100], ["hourFrom", 0, 23], ["hourTo", 1, 24], ["maxTurns", 3, 40]]) if (b[k] !== undefined) p[k] = Math.min(hi, Math.max(lo, Number(b[k]) || lo));
  res.json({ config: await saveCfg(p) });
}));
api.post("/agent/reset-prompt", wrap(async (req, res) => res.json({ config: await saveCfg({ prompt: DEFAULT_PROMPT }) })));
api.post("/agent/enroll", wrap(async (req, res) => {
  const b = req.body || {};
  let ids = Array.isArray(b.ids) ? b.ids.map(Number).filter(Boolean) : [];
  if (b.stage) ids = ids.concat((await q(`SELECT id FROM leads WHERE stage=$1`, [String(b.stage)])).rows.map((r) => r.id));
  if (!ids.length) return res.status(400).json({ error: "Choisis au moins un prospect" });
  const r = await q(`UPDATE leads SET agent_state='queued', agent_note=NULL, agent_turns=0 WHERE id = ANY($1::int[]) AND phone IS NOT NULL AND phone <> '' AND (agent_state IS NULL OR agent_state IN ('stopped','paused'))
      AND stage IS DISTINCT FROM 'gagne' AND status NOT IN ('pas_interesse') RETURNING id`, [ids]);
  res.json({ added: r.rowCount, skipped: ids.length - r.rowCount });
}));
api.post("/agent/leads/:id/state", wrap(async (req, res) => {
  const s = req.body && req.body.state, id = Number(req.params.id);
  if (s === "remove") await q(`UPDATE leads SET agent_state=NULL, agent_next_at=NULL, agent_note=NULL WHERE id=$1`, [id]);
  else if (["paused", "stopped", "handoff", "queued"].includes(s)) await setState(id, s, s === "paused" ? "Mis en pause" : null);
  else if (s === "active") {
    await q(`UPDATE leads SET agent_state='active', agent_next_at=CASE WHEN (SELECT direction FROM messages WHERE lead_id=$1 AND channel='whatsapp' ORDER BY created_at DESC, id DESC LIMIT 1)='in' THEN now() ELSE NULL END WHERE id=$1`, [id]);
  } else return res.status(400).json({ error: "État inconnu" });
  res.json({ ok: true });
}));
api.post("/agent/preview", wrap(async (req, res) => {
  const lead = (await q(`SELECT * FROM leads WHERE id=$1`, [Number(req.body && req.body.leadId) || 0])).rows[0];
  if (!lead) return res.status(404).json({ error: "Prospect introuvable" });
  try { res.json({ text: await firstMessage(lead, await cfg()) }); } catch (e) { res.status(502).json({ error: e.message }); }
}));

function start() { setInterval(() => tick().catch(() => {}), 20000); }
async function migrate() { await cfg(); }

module.exports = { api, start, migrate, onInbound, humanTook, tick, DEFAULT_PROMPT };
