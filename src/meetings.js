// Réunions (façon Fathom) : enregistre une visio Google Meet depuis le navigateur,
// la transcrit (Deepgram, une voix par piste : toi / ton interlocuteur) et en fait un compte rendu (Claude).
const express = require("express");
const config = require("./config");
const { q, getSettings } = require("./db");
const { transcribe } = require("./transcribe");

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);
const str = (v, n = 200) => String(v ?? "").trim().slice(0, n);
const MAX_BYTES = 600 * 1024 * 1024; // 600 Mo, large pour plusieurs heures d'audio

async function migrate() {
  await q(`
    CREATE TABLE IF NOT EXISTS meetings (
      id          SERIAL PRIMARY KEY,
      title       TEXT NOT NULL,
      lead_id     INTEGER,
      mime        TEXT NOT NULL,
      size        BIGINT NOT NULL DEFAULT 0,
      duration    INTEGER,
      source      TEXT NOT NULL DEFAULT 'live',   -- live | upload
      status      TEXT NOT NULL DEFAULT 'recording', -- recording | queued | transcribing | summarizing | done | error
      error       TEXT,
      transcript  TEXT,
      summary     JSONB,
      created_by  TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      done_at     TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS meetings_created ON meetings (created_at DESC);
    CREATE TABLE IF NOT EXISTS meeting_chunks (
      meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      seq        INTEGER NOT NULL,
      data       BYTEA NOT NULL,
      PRIMARY KEY (meeting_id, seq)
    );
  `);
  await q(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS video_id INTEGER`).catch(() => {});
  await q(`DELETE FROM meetings WHERE status='recording' AND created_at < now() - interval '2 days'`).catch(() => {});
  // reprise après redémarrage
  const r = await q(`SELECT id FROM meetings WHERE status IN ('queued','transcribing','summarizing')`).catch(() => ({ rows: [] }));
  r.rows.forEach((m) => setTimeout(() => processMeeting(m.id), 5000));
}

async function audioOf(id) {
  const r = await q(`SELECT data FROM meeting_chunks WHERE meeting_id=$1 ORDER BY seq`, [id]);
  return Buffer.concat(r.rows.map((x) => x.data));
}

async function claudeCall(system, user, maxTokens) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": config.anthropicApiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: config.anthropicModel, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }),
  });
  if (!res.ok) throw new Error(`Claude ${res.status} : ${(await res.text().catch(() => "")).slice(0, 300)}`);
  const j = await res.json();
  const t = (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("").replace(/```json|```/g, "");
  return { t, cut: j.stop_reason === "max_tokens" };
}

function parseJson(t) {
  const s = t.indexOf("{"), e = t.lastIndexOf("}");
  if (s < 0 || e < 0) throw new Error("Compte rendu illisible");
  return JSON.parse(t.slice(s, e + 1));
}

// Réunions longues : réponse large (12 000 tokens) ; si le JSON est coupé ou invalide, 2e essai plus concis.
async function claudeJson(system, user, maxTokens = 12000) {
  let r = await claudeCall(system, user, maxTokens);
  try { if (!r.cut) return parseJson(r.t); } catch {}
  r = await claudeCall(system, user + "\n\nIMPORTANT : sois plus concis (listes de 8 éléments maximum, resume de 6 phrases, 10 moments maximum, email_suivi court) et vérifie que le JSON est complet et valide : guillemets doubles internes échappés, aucun texte hors du JSON.", maxTokens);
  try { return parseJson(r.t); }
  catch { throw new Error("Le compte rendu de l'IA est incomplet. Clique sur Réessayer."); }
}

const SYSTEM = `Tu es l'assistant de réunion de Biznify. Tu rédiges des comptes rendus de visioconférences commerciales et de suivi client : clairs, factuels, actionnables. Tu tutoies l'utilisateur. Tu réponds en français, uniquement avec du JSON valide. Tu n'inventes rien : si une information n'est pas dans la transcription, tu laisses le champ vide.`;

function summaryPrompt(m, transcript, s, lead) {
  return `Réunion « ${m.title} »${lead ? ` avec ${lead.company || lead.name}` : ""}. L'utilisateur s'appelle ${s.prenom || "l'utilisateur"}.
Offre de l'utilisateur, pour le contexte : ${s.offre || "non précisée"}

Dans la transcription, « ${s.prenom || "Moi"} » est l'utilisateur (son micro) et « Interlocuteur » regroupe les autres participants (le son de la visio). Si plusieurs personnes parlent côté interlocuteur, déduis-le du contenu quand c'est possible. La transcription automatique peut contenir des erreurs : interprète avec bon sens.

Réponds UNIQUEMENT avec cet objet JSON :
{"titre":"<titre court et parlant de la réunion>",
"resume":"<4 à 6 phrases : contexte, ce qui s'est dit, où on en est>",
"points_cles":["<point important>"],
"besoins":["<besoin, problème ou objectif exprimé par l'interlocuteur>"],
"objections":[{"objection":"<frein exprimé>","reponse":"<ce que l'utilisateur a répondu, ou vide>"}],
"decisions":["<décision prise>"],
"prochaines_etapes":[{"qui":"<toi ou l'interlocuteur>","quoi":"<action>","quand":"<échéance si dite, sinon vide>"}],
"budget":"<budget ou prix évoqué, sinon vide>",
"temperature":"<chaud | tiède | froid : intérêt de l'interlocuteur>",
"moments":[{"t":"<m:ss>","quoi":"<moment marquant>"}],
"email_suivi":"<email de suivi prêt à envoyer à l'interlocuteur, en vouvoiement, qui reprend les points clés et les prochaines étapes, signé ${s.prenom || ""}>"}

TRANSCRIPTION :
"""
${String(transcript).slice(0, 120000)}
"""`;
}

const running = new Set();
async function processMeeting(id) {
  if (running.has(id)) return;
  running.add(id);
  try {
    const m = (await q(`SELECT * FROM meetings WHERE id=$1`, [id])).rows[0];
    if (!m) return;
    const s = await getSettings();
    const me = s.prenom || "Moi";
    let transcript = m.transcript, duration = m.duration;
    if (!transcript) {
      if (!config.deepgramApiKey) throw new Error("Transcription impossible : DEEPGRAM_API_KEY manquant");
      await q(`UPDATE meetings SET status='transcribing', error=NULL WHERE id=$1`, [id]);
      const buf = await audioOf(id);
      if (!buf.length) throw new Error("Enregistrement vide");
      const t = await transcribe(buf, String(m.mime).split(";")[0]);
      // enregistrement en direct : piste 1 = ton micro, piste 2 = la visio
      transcript = m.source === "live" ? t.text.replace(/\bVoix 1\b/g, me).replace(/\bVoix 2\b/g, "Interlocuteur") : t.text;
      duration = duration || t.duration;
      if (!transcript || t.words < 5) throw new Error("Rien d'audible dans l'enregistrement. Vérifie que « Partager l'audio de l'onglet » était coché.");
      await q(`UPDATE meetings SET transcript=$2, duration=$3, status='summarizing' WHERE id=$1`, [id, transcript, duration]);
    } else await q(`UPDATE meetings SET status='summarizing', error=NULL WHERE id=$1`, [id]);
    const lead = m.lead_id ? (await q(`SELECT * FROM leads WHERE id=$1`, [m.lead_id])).rows[0] : null;
    const sum = await claudeJson(SYSTEM, summaryPrompt(m, transcript, s, lead));
    const title = m.title === "Réunion" && sum.titre ? str(sum.titre, 120) : m.title;
    await q(`UPDATE meetings SET summary=$2, title=$3, status='done', done_at=now() WHERE id=$1`, [id, sum, title]);
    const act = require("./activity");
    await act.log("meeting", { leadId: m.lead_id, title: `Compte rendu prêt : ${title}`, detail: sum.resume ? String(sum.resume).slice(0, 160) : null, ref: `meeting:${id}` }).catch(() => {});
    if (m.lead_id) {
      const steps = (sum.prochaines_etapes || []).map((x) => `- ${x.qui ? x.qui + " : " : ""}${x.quoi}${x.quand ? ` (${x.quand})` : ""}`).join("\n");
      await act.noteLead(m.lead_id, `Réunion « ${title} » : ${sum.resume || ""}${steps ? `\nProchaines étapes :\n${steps}` : ""}`).catch(() => {});
    }
    try { require("./mobile").notify({ title: "📝 Compte rendu prêt", body: title, url: "/#meetings", tag: `meeting-${id}` }); } catch {}
  } catch (e) {
    console.warn("Réunion", id, e.message);
    await q(`UPDATE meetings SET status='error', error=$2 WHERE id=$1`, [id, String(e.message).slice(0, 500)]).catch(() => {});
  } finally { running.delete(id); }
}

const view = (m) => ({
  id: m.id, title: m.title, lead_id: m.lead_id, lead_name: m.lead_name || null, mime: m.mime, size: Number(m.size), duration: m.duration,
  source: m.source, status: m.status, error: m.error, created_at: m.created_at, done_at: m.done_at,
  summary: m.summary || null, transcript: m.transcript === undefined ? undefined : m.transcript,
  video: m.video_token ? { token: m.video_token, url: `${require("./twilio").publicUrl() || ""}/v/${m.video_token}`, src: `/v/${m.video_token}/video` } : null,
});
const LIST_COLS = `m.id, m.title, m.lead_id, m.mime, m.size, m.duration, m.source, m.status, m.error, m.created_at, m.done_at, m.summary,
  COALESCE(NULLIF(l.company,''), NULLIF(l.name,'')) AS lead_name,
  (SELECT token FROM videos v WHERE v.id=m.video_id AND v.status='ready') AS video_token`;

const api = express.Router();
api.get("/meetings", wrap(async (req, res) => {
  const r = await q(`SELECT ${LIST_COLS} FROM meetings m LEFT JOIN leads l ON l.id=m.lead_id WHERE m.status<>'recording' OR m.created_at > now() - interval '6 hours' ORDER BY m.created_at DESC LIMIT 200`);
  res.json({ meetings: r.rows.map(view), ready: { deepgram: !!config.deepgramApiKey, claude: !!config.anthropicApiKey } });
}));
api.get("/meetings/leads", wrap(async (req, res) => {
  const r = await q(`SELECT id, COALESCE(NULLIF(company,''), NULLIF(name,''), phone, email) AS name FROM leads ORDER BY updated_at DESC NULLS LAST LIMIT 2000`);
  res.json({ leads: r.rows });
}));
api.get("/meetings/:id", wrap(async (req, res) => {
  const r = await q(`SELECT m.*, COALESCE(NULLIF(l.company,''), NULLIF(l.name,'')) AS lead_name,
    (SELECT token FROM videos v WHERE v.id=m.video_id AND v.status='ready') AS video_token FROM meetings m LEFT JOIN leads l ON l.id=m.lead_id WHERE m.id=$1`, [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ error: "Réunion introuvable" });
  res.json({ meeting: view(r.rows[0]) });
}));
api.post("/meetings", wrap(async (req, res) => {
  const b = req.body || {};
  const mime = str(b.mime, 80) || "audio/webm";
  if (!/^(audio|video)\//.test(mime)) return res.status(400).json({ error: "Format non pris en charge" });
  const r = await q(`INSERT INTO meetings (title, lead_id, mime, source, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [str(b.title, 120) || "Réunion", Number(b.lead_id) || null, mime, b.source === "upload" ? "upload" : "live", req.user ? req.user.name : null]);
  res.json({ meeting: view(r.rows[0]) });
}));
api.post("/meetings/:id/chunk", express.raw({ type: () => true, limit: "60mb" }), wrap(async (req, res) => {
  const seq = Number(req.query.seq);
  if (!Number.isInteger(seq) || seq < 0) return res.status(400).json({ error: "Morceau invalide" });
  const m = (await q(`SELECT status, size FROM meetings WHERE id=$1`, [req.params.id])).rows[0];
  if (!m) return res.status(404).json({ error: "Réunion introuvable" });
  if (m.status !== "recording") return res.status(409).json({ error: "Enregistrement déjà terminé" });
  if (Number(m.size) + req.body.length > MAX_BYTES) return res.status(413).json({ error: "Enregistrement trop long" });
  await q(`INSERT INTO meeting_chunks (meeting_id, seq, data) VALUES ($1,$2,$3) ON CONFLICT (meeting_id, seq) DO UPDATE SET data=EXCLUDED.data`, [req.params.id, seq, req.body]);
  await q(`UPDATE meetings SET size=(SELECT COALESCE(sum(length(data)),0) FROM meeting_chunks WHERE meeting_id=$1) WHERE id=$1`, [req.params.id]);
  res.json({ ok: true });
}));
api.post("/meetings/:id/finish", wrap(async (req, res) => {
  const b = req.body || {};
  const r = await q(`UPDATE meetings SET status='queued', duration=COALESCE($2, duration) WHERE id=$1 AND status='recording' RETURNING id`, [req.params.id, Number(b.duration) || null]);
  if (!r.rows[0]) return res.status(409).json({ error: "Déjà envoyé" });
  setImmediate(() => processMeeting(Number(req.params.id)));
  res.json({ ok: true });
}));
api.post("/meetings/:id/retry", wrap(async (req, res) => {
  await q(`UPDATE meetings SET status='queued', error=NULL WHERE id=$1 AND status='error'`, [req.params.id]);
  setImmediate(() => processMeeting(Number(req.params.id)));
  res.json({ ok: true });
}));
api.put("/meetings/:id", wrap(async (req, res) => {
  const b = req.body || {};
  const r = await q(`UPDATE meetings SET title=COALESCE($2,title), lead_id=CASE WHEN $4 THEN $3 ELSE lead_id END WHERE id=$1 RETURNING *`,
    [req.params.id, b.title !== undefined ? str(b.title, 120) || "Réunion" : null, Number(b.lead_id) || null, b.lead_id !== undefined]);
  if (!r.rows[0]) return res.status(404).json({ error: "Réunion introuvable" });
  res.json({ meeting: view(r.rows[0]) });
}));
/* ---------- Vidéo de la réunion (stockée comme les vidéos, lien de partage inclus) ---------- */
const VMAX = 4 * 1024 ** 3;
api.post("/meetings/:id/video", wrap(async (req, res) => {
  const m = (await q(`SELECT id, title, lead_id, status, video_id FROM meetings WHERE id=$1`, [req.params.id])).rows[0];
  if (!m) return res.status(404).json({ error: "Réunion introuvable" });
  if (m.video_id) return res.json({ video_id: m.video_id });
  const mime = str((req.body || {}).mime, 100).split(";")[0];
  if (!/^video\/(webm|mp4|x-matroska)$/.test(mime)) return res.status(400).json({ error: "Format vidéo non pris en charge" });
  const token = require("crypto").randomBytes(9).toString("base64url");
  const v = (await q(`INSERT INTO videos (token, title, lead_id, mode, mime, created_by) VALUES ($1,$2,$3,'meeting',$4,$5) RETURNING id`,
    [token, m.title, m.lead_id, mime, req.user ? req.user.name : null])).rows[0];
  await q(`UPDATE meetings SET video_id=$2 WHERE id=$1`, [m.id, v.id]);
  res.json({ video_id: v.id });
}));
const meetingVideo = async (id) => (await q(`SELECT v.id, v.status FROM meetings m JOIN videos v ON v.id=m.video_id WHERE m.id=$1`, [id])).rows[0];
api.post("/meetings/:id/video/chunk", express.raw({ type: () => true, limit: "16mb" }), wrap(async (req, res) => {
  const start = Number(req.query.start);
  if (!Number.isSafeInteger(start) || start < 0 || !req.body || !req.body.length) return res.status(400).json({ error: "Morceau invalide" });
  if (start + req.body.length > VMAX) return res.status(413).json({ error: "Vidéo trop lourde" });
  const v = await meetingVideo(req.params.id);
  if (!v) return res.status(404).json({ error: "Vidéo introuvable" });
  if (v.status !== "uploading") return res.status(409).json({ error: "Vidéo déjà terminée" });
  await q(`INSERT INTO video_chunks (video_id, start, len, data) VALUES ($1,$2,$3,$4)
           ON CONFLICT (video_id, start) DO UPDATE SET len=EXCLUDED.len, data=EXCLUDED.data`, [v.id, start, req.body.length, req.body]);
  res.json({ ok: true });
}));
api.post("/meetings/:id/video/finish", express.json({ limit: "3mb" }), wrap(async (req, res) => {
  const b = req.body || {};
  const v = await meetingVideo(req.params.id);
  if (!v) return res.status(404).json({ error: "Vidéo introuvable" });
  const size = Number(b.size);
  const got = (await q(`SELECT COALESCE(sum(len),0)::bigint AS n, COALESCE(max(start+len),0)::bigint AS e FROM video_chunks WHERE video_id=$1`, [v.id])).rows[0];
  if (!Number.isSafeInteger(size) || size <= 0 || Number(got.n) !== size || Number(got.e) !== size) return res.status(409).json({ error: "Envoi vidéo incomplet", received: Number(got.n) });
  const mm = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.thumb || ""));
  await q(`UPDATE videos SET status='ready', size=$2, duration=$3, thumb=COALESCE($4, thumb) WHERE id=$1`,
    [v.id, size, Math.max(0, Math.round(Number(b.duration) || 0)) || null, mm ? Buffer.from(mm[1], "base64") : null]);
  res.json({ ok: true });
}));

api.delete("/meetings/:id", wrap(async (req, res) => {
  const m = (await q(`SELECT video_id FROM meetings WHERE id=$1`, [req.params.id])).rows[0];
  if (m && m.video_id) await q(`DELETE FROM videos WHERE id=$1`, [m.video_id]);
  await q(`DELETE FROM meetings WHERE id=$1`, [req.params.id]);
  res.json({ ok: true });
}));
api.get("/meetings/:id/audio", wrap(async (req, res) => {
  const m = (await q(`SELECT mime FROM meetings WHERE id=$1`, [req.params.id])).rows[0];
  if (!m) return res.status(404).end();
  const buf = await audioOf(req.params.id);
  const total = buf.length;
  res.setHeader("Content-Type", String(m.mime).split(";")[0]);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "private, max-age=3600");
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
  if (range && total) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), total - 1) : total - 1;
    if (start >= total) { res.status(416).setHeader("Content-Range", `bytes */${total}`); return res.end(); }
    res.status(206).setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
    res.setHeader("Content-Length", end - start + 1);
    return res.end(buf.subarray(start, end + 1));
  }
  res.setHeader("Content-Length", total);
  res.end(buf);
}));

module.exports = { migrate, api };
