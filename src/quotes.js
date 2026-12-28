// Devis : création, lien à signer en ligne (signature électronique + tampon de l'entreprise), PDF signé, acompte
const crypto = require("crypto");
const express = require("express");
const { q } = require("./db");
const billing = require("./billing");
const stripe = require("./stripe");
const mailer = require("./mailer");
const activity = require("./activity");
const quotePdf = require("./quote-pdf");
const quoteDoc = require("./quote-doc");
const htmlPdf = require("./html-pdf");
const config = require("./config");

/* ---------- Blocs de présentation (offre, points forts, étapes, garantie, encadrés, tableaux) ---------- */
const TYPES = ["hero", "highlights", "steps", "guarantee", "callout", "cards", "text", "table", "payment", "pagebreak"];
const S = (v, n) => String(v ?? "").slice(0, n);
function cleanBlocks(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((x) => x && TYPES.includes(x.type)).slice(0, 20).map((x) => {
    const d = x.data || {};
    const items = (arr, f) => (Array.isArray(arr) ? arr.slice(0, 6).map(f) : []);
    const lines = (v) => (Array.isArray(v) ? v.join("\n") : S(v, 3000));
    const data = {
      hero: () => ({ eyebrow: S(d.eyebrow, 60), title: S(d.title, 160), text: S(d.text, 800), price: S(d.price, 30), period: S(d.period, 30), lines: lines(d.lines), badge: S(d.badge, 60) }),
      highlights: () => ({ items: items(d.items, (i) => ({ title: S(i.title, 60), text: S(i.text, 200) })) }),
      steps: () => ({ title: S(d.title, 80), items: items(d.items, (i) => ({ label: S(i.label, 30), title: S(i.title, 80), text: S(i.text, 300) })) }),
      guarantee: () => ({ title: S(d.title, 80), text: S(d.text, 1500) }),
      callout: () => ({ title: S(d.title, 120), lead: S(d.lead, 400), bullets: lines(d.bullets) }),
      cards: () => ({ items: items(d.items, (i) => ({ title: S(i.title, 100), bullets: lines(i.bullets) })) }),
      text: () => ({ title: S(d.title, 120), text: S(d.text, 3000) }),
      table: () => ({ title: S(d.title, 120), intro: S(d.intro, 1500), rows: lines(d.rows), note: S(d.note, 1500) }),
      payment: () => ({ title: S(d.title, 120), intro: S(d.intro, 600), items: items(d.items, (i) => ({ title: S(i.title, 100), deposit: S(i.deposit, 30), bullets: lines(i.bullets) })).filter((i) => i.title.trim()).slice(0, 4) }),
      pagebreak: () => ({}),
    }[x.type]();
    return { type: x.type, data, ...(x.place === "before" || x.place === "after" ? { place: x.place } : {}) };
  });
}
const cleanRows = (v) => (Array.isArray(v) ? v.slice(0, 6).map((r) => ({ label: S(r && r.label, 80).trim(), value: S(r && r.value, 60).trim() })).filter((r) => r.label) : []);

async function migrate() {
  await q(`
    CREATE TABLE IF NOT EXISTS quotes (
      id               SERIAL PRIMARY KEY,
      number           TEXT NOT NULL UNIQUE,
      token            TEXT NOT NULL UNIQUE,
      lead_id          INTEGER,
      title            TEXT,
      client           JSONB NOT NULL DEFAULT '{}',
      items            JSONB NOT NULL DEFAULT '[]',
      currency         TEXT NOT NULL DEFAULT 'eur',
      vat_rate         NUMERIC(5,2) NOT NULL DEFAULT 0,
      subtotal_cents   INTEGER NOT NULL DEFAULT 0,
      vat_cents        INTEGER NOT NULL DEFAULT 0,
      total_cents      INTEGER NOT NULL DEFAULT 0,
      deposit_pct      INTEGER NOT NULL DEFAULT 0,
      issue_date       DATE NOT NULL DEFAULT CURRENT_DATE,
      valid_until      DATE,
      notes            TEXT,
      status           TEXT NOT NULL DEFAULT 'envoye', -- envoye | signe | refuse | annule
      sent_at          TIMESTAMPTZ,
      viewed_at        TIMESTAMPTZ,
      signed_at        TIMESTAMPTZ,
      signer_name      TEXT,
      signer_email     TEXT,
      signer_ip        TEXT,
      signer_ua        TEXT,
      signature        TEXT,           -- image PNG de la signature du client
      doc_hash         TEXT,           -- empreinte SHA-256 du devis au moment de la signature
      refused_at       TIMESTAMPTZ,
      refuse_reason    TEXT,
      deposit_invoice_id INTEGER,
      invoice_id       INTEGER,
      created_by       TEXT,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS quotes_created ON quotes (created_at DESC);
    ALTER TABLE quotes ADD COLUMN IF NOT EXISTS blocks JSONB NOT NULL DEFAULT '[]';
    ALTER TABLE quotes ADD COLUMN IF NOT EXISTS client_logo TEXT;
    ALTER TABLE quotes ADD COLUMN IF NOT EXISTS auto_invoice TEXT;
    ALTER TABLE quotes ADD COLUMN IF NOT EXISTS auto_invoice_cents INTEGER;
    ALTER TABLE quotes ADD COLUMN IF NOT EXISTS auto_invoice_sent_at TIMESTAMPTZ;
    ALTER TABLE quotes ADD COLUMN IF NOT EXISTS payment_choice JSONB;
    ALTER TABLE quotes ADD COLUMN IF NOT EXISTS items_title TEXT;
    ALTER TABLE quotes ADD COLUMN IF NOT EXISTS total_label TEXT;
    ALTER TABLE quotes ADD COLUMN IF NOT EXISTS totals_note TEXT;
    ALTER TABLE quotes ADD COLUMN IF NOT EXISTS total_rows JSONB NOT NULL DEFAULT '[]';
  `);
}

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);
const quoteUrl = (qt) => `${billing.payBase()}/devis/${qt.token}`;
const today = () => new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Paris" }));
const expired = (qt) => qt.status === "envoye" && qt.valid_until && new Date(qt.valid_until) < new Date(today().toDateString());
const serialize = (qt) => ({ ...qt, signature: undefined, has_signature: !!qt.signature, url: quoteUrl(qt), vat_rate: Number(qt.vat_rate), expired: expired(qt) });
const who = (qt) => (qt.client && (qt.client.company || qt.client.name)) || "un client";

// Ce qui est signé : le contenu exact du devis
function fingerprint(qt) {
  const doc = { number: qt.number, title: qt.title, client: qt.client, items: qt.items, vat_rate: Number(qt.vat_rate), subtotal: qt.subtotal_cents, vat: qt.vat_cents, total: qt.total_cents, deposit_pct: qt.deposit_pct, issue_date: String(qt.issue_date && new Date(qt.issue_date).toISOString().slice(0, 10)), valid_until: qt.valid_until ? new Date(qt.valid_until).toISOString().slice(0, 10) : null, notes: qt.notes || "" };
  if (qt.payment_choice) doc.payment = qt.payment_choice; // option de paiement choisie par le client
  return crypto.createHash("sha256").update(JSON.stringify(doc)).digest("hex");
}

async function nextNumber(prefix) {
  const y = new Date().getFullYear();
  const r = await q(`SELECT number FROM quotes WHERE number LIKE $1`, [`${prefix}-${y}-%`]);
  const max = r.rows.reduce((m, x) => Math.max(m, Number(x.number.split("-").pop()) || 0), 0);
  return `${prefix}-${y}-${String(max + 1).padStart(4, "0")}`;
}

const autoMode = (b) => (b.autoInvoice === "total" || b.autoInvoice === "amount" ? b.autoInvoice : null);
function readBody(b) {
  const items = billing.cleanItems(b.items);
  if (!items.length) throw new Error("Ajoute au moins une ligne avec un libellé et un montant");
  const c = b.client || {};
  const client = {
    name: String(c.name || "").trim().slice(0, 200), company: String(c.company || "").trim().slice(0, 200), role: String(c.role || "").trim().slice(0, 80),
    email: String(c.email || "").trim().slice(0, 200), address: String(c.address || "").trim().slice(0, 600), vat: String(c.vat || "").trim().slice(0, 60),
  };
  if (!client.name && !client.company) throw new Error("Indique le nom du client ou de son entreprise");
  if (client.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(client.email)) throw new Error("Email du client invalide");
  const vatRate = Math.max(0, Math.min(100, Number(String(b.vatRate ?? 0).replace(",", ".")) || 0));
  const t = billing.totals(items, vatRate);
  if (t.total < 50) throw new Error("Le total doit être d'au moins 0,50 €");
  if (autoMode(b) === "amount" && !(Number(String(b.autoInvoiceEuros ?? 0).replace(/\s/g, "").replace(",", ".")) >= 0.5)) throw new Error("Indique le montant à facturer à la signature (0,50 € minimum)");
  const date = (v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  return {
    items, client, vatRate, t, title: String(b.title || "").trim().slice(0, 200), notes: String(b.notes || "").trim().slice(0, 3000),
    issue: date(b.issueDate), until: date(b.validUntil), leadId: Number(b.leadId) || null,
    deposit: Math.max(0, Math.min(100, Math.round(Number(String(b.depositPct ?? 0).replace(",", ".")) || 0))),
    autoInvoice: autoMode(b), autoCents: autoMode(b) === "amount" ? Math.round((Number(String(b.autoInvoiceEuros ?? 0).replace(/\s/g, "").replace(",", ".")) || 0) * 100) : null,
    blocks: cleanBlocks(b.blocks), itemsTitle: S(b.itemsTitle, 80).trim() || null, totalLabel: S(b.totalLabel, 80).trim() || null,
    totalsNote: S(b.totalsNote, 600).trim() || null, totalRows: cleanRows(b.totalRows),
    clientLogo: b.clientLogo === null || b.clientLogo === "" ? null : /^data:image\/(png|jpeg|webp|svg\+xml);base64,/.test(b.clientLogo || "") && b.clientLogo.length < 400000 ? b.clientLogo : undefined,
  };
}

// Facture créée depuis le devis (acompte à la signature, ou solde)
async function createInvoice(qt, { kind }) {
  const b = await billing.getBilling();
  let items, title, notes;
  if (kind === "auto") {
    if (qt.auto_invoice === "total") {
      items = qt.items.map((it) => ({ ...it }));
      title = qt.title || `Devis ${qt.number}`;
      notes = `Facture établie à la signature du devis ${qt.number}.`;
    } else {
      const unit = Math.round(qt.auto_invoice_cents / (1 + Number(qt.vat_rate) / 100));
      items = [{ label: `${qt.title || "Prestation"} (devis ${qt.number})`, qty: 1, unit_cents: unit }];
      title = `${qt.title || "Devis"} · devis ${qt.number}`;
      notes = `Facture émise automatiquement à la signature du devis ${qt.number}.`;
    }
  } else if (kind === "deposit" && qt.payment_choice) {
    // Option de paiement choisie par le client sur le devis (ex. 1 fois, 2 fois, 3 fois)
    const ch = qt.payment_choice, full = ch.deposit_cents >= qt.total_cents;
    items = [{ label: `${full ? "Règlement" : "Acompte"} à la signature du devis ${qt.number} (${ch.title})`, qty: 1, unit_cents: Math.round(ch.deposit_cents / (1 + Number(qt.vat_rate) / 100)) }];
    title = `${full ? "Règlement" : "Acompte"} · devis ${qt.number}`;
    notes = `Option de paiement choisie à la signature : ${ch.title}.`;
  } else if (kind === "deposit") {
    const pct = qt.deposit_pct;
    items = [{ label: `Acompte de ${pct} % sur le devis ${qt.number}${qt.title ? ` (${qt.title})` : ""}`, qty: 1, unit_cents: Math.round((qt.subtotal_cents * pct) / 100) }];
    title = `Acompte ${pct} % · devis ${qt.number}`;
    notes = `Acompte demandé à la signature du devis ${qt.number}.`;
  } else {
    const dep = qt.deposit_invoice_id ? (await q(`SELECT subtotal_cents FROM invoices WHERE id=$1 AND status<>'annulee'`, [qt.deposit_invoice_id])).rows[0] : null;
    items = qt.items.map((it) => ({ ...it }));
    if (dep) items.push({ label: `Acompte déjà facturé (devis ${qt.number})`, qty: 1, unit_cents: -dep.subtotal_cents });
    title = qt.title || `Devis ${qt.number}`;
    notes = `Facture établie selon le devis ${qt.number}${qt.signed_at ? ` signé le ${new Date(qt.signed_at).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}` : ""}.`;
  }
  const t = billing.totals(items, Number(qt.vat_rate));
  if (t.total < 50) throw new Error("Montant à facturer trop faible");
  for (let attempt = 0; attempt < 3; attempt++) {
    const number = await billing.nextNumber(b.prefix);
    try {
      const r = await q(
        `INSERT INTO invoices (number, token, lead_id, title, client, items, vat_rate, subtotal_cents, vat_cents, total_cents, issue_date, due_date, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,CURRENT_DATE,CURRENT_DATE + 7,$11) RETURNING *`,
        [number, crypto.randomBytes(18).toString("base64url"), qt.lead_id, title, qt.client, JSON.stringify(items), qt.vat_rate, t.subtotal, t.vat, t.total, notes]);
      const inv = r.rows[0];
      await q(`UPDATE quotes SET ${kind === "final" ? "invoice_id" : "deposit_invoice_id"}=$2${kind === "auto" && qt.auto_invoice === "total" ? ", invoice_id=$2" : ""} WHERE id=$1`, [qt.id, inv.id]);
      await activity.log("invoice", { leadId: qt.lead_id, title: `Facture ${number} créée depuis le devis ${qt.number}`, detail: title, amountCents: t.total, ref: `invoice-created:${inv.id}` });
      return inv;
    } catch (e) { if (e.code !== "23505") throw e; }
  }
  throw new Error("Numéro de facture déjà pris, réessaie");
}

/* ---------- API (onglet Factures › Devis) ---------- */
const api = express.Router();
api.get("/quotes", wrap(async (req, res) => {
  const r = await q(`SELECT qt.*, i.token AS deposit_token, i.status AS deposit_status, f.token AS invoice_token, f.number AS invoice_number
    FROM quotes qt LEFT JOIN invoices i ON i.id=qt.deposit_invoice_id LEFT JOIN invoices f ON f.id=qt.invoice_id ORDER BY qt.created_at DESC LIMIT 500`);
  const list = r.rows.map((x) => ({ ...serialize(x), invoice_url: x.invoice_token ? billing.invoiceUrl({ token: x.invoice_token }) : null }));
  const sum = (f) => list.filter(f).reduce((s, x) => s + x.total_cents, 0);
  res.json({ quotes: list, totals: { pending: sum((x) => x.status === "envoye" && !x.expired), signed: sum((x) => x.status === "signe"), count: list.length,
    rate: (() => { const done = list.filter((x) => ["signe", "refuse"].includes(x.status) || x.expired).length; return done ? Math.round((100 * list.filter((x) => x.status === "signe").length) / done) : null; })() } });
}));
api.post("/quotes", wrap(async (req, res) => {
  let d; try { d = readBody(req.body || {}); } catch (e) { return res.status(400).json({ error: e.message }); }
  const b = await billing.getBilling();
  for (let attempt = 0; attempt < 3; attempt++) {
    const number = await nextNumber(b.quotePrefix || "DV");
    try {
      const r = await q(`INSERT INTO quotes (number, token, lead_id, title, client, items, vat_rate, subtotal_cents, vat_cents, total_cents, deposit_pct, issue_date, valid_until, notes, created_by,
          blocks, client_logo, items_title, total_label, totals_note, total_rows)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,COALESCE($12::date, CURRENT_DATE),COALESCE($13::date, CURRENT_DATE + $14::int),$15,$16,$17,$18,$19,$20,$21,$22) RETURNING *`,
        [number, crypto.randomBytes(18).toString("base64url"), d.leadId, d.title, d.client, JSON.stringify(d.items), d.vatRate, d.t.subtotal, d.t.vat, d.t.total, d.deposit, d.issue, d.until, b.quoteValidityDays || 30, d.notes, req.user ? req.user.name : null,
          JSON.stringify(d.blocks), d.clientLogo || null, d.itemsTitle, d.totalLabel, d.totalsNote, JSON.stringify(d.totalRows)]);
      await q(`UPDATE quotes SET auto_invoice=$2, auto_invoice_cents=$3 WHERE id=$1`, [r.rows[0].id, d.autoInvoice, d.autoCents]); r.rows[0].auto_invoice = d.autoInvoice; r.rows[0].auto_invoice_cents = d.autoCents;
      if (d.leadId && d.client.email) await q(`UPDATE leads SET email=COALESCE(NULLIF(email,''), $2) WHERE id=$1`, [d.leadId, d.client.email]).catch(() => {});
      await activity.log("quote", { leadId: d.leadId, title: `Devis ${number} créé pour ${d.client.company || d.client.name}`, detail: d.title, amountCents: d.t.total, ref: `quote-created:${r.rows[0].id}` });
      if (d.leadId) await activity.noteLead(d.leadId, `Devis ${number} créé : ${activity.euro(d.t.total)}`);
      return res.json({ quote: serialize(r.rows[0]) });
    } catch (e) { if (e.code !== "23505") throw e; }
  }
  res.status(409).json({ error: "Numéro de devis déjà pris, réessaie" });
}));
api.patch("/quotes/:id", wrap(async (req, res) => {
  const cur = (await q(`SELECT * FROM quotes WHERE id=$1`, [req.params.id])).rows[0];
  if (!cur) return res.status(404).json({ error: "Devis introuvable" });
  if (cur.status === "signe") return res.status(409).json({ error: "Un devis signé ne se modifie plus. Crée un nouveau devis." });
  let d; try { d = readBody(req.body || {}); } catch (e) { return res.status(400).json({ error: e.message }); }
  const r = await q(`UPDATE quotes SET lead_id=$2, title=$3, client=$4, items=$5, vat_rate=$6, subtotal_cents=$7, vat_cents=$8, total_cents=$9, deposit_pct=$10,
      issue_date=COALESCE($11::date, issue_date), valid_until=COALESCE($12::date, valid_until), notes=$13, status=CASE WHEN status='refuse' THEN 'envoye' ELSE status END,
      blocks=$14, client_logo=CASE WHEN $15 THEN $16 ELSE client_logo END, items_title=$17, total_label=$18, totals_note=$19, total_rows=$20 WHERE id=$1 RETURNING *`,
    [cur.id, d.leadId, d.title, d.client, JSON.stringify(d.items), d.vatRate, d.t.subtotal, d.t.vat, d.t.total, d.deposit, d.issue, d.until, d.notes,
      JSON.stringify(d.blocks), d.clientLogo !== undefined, d.clientLogo || null, d.itemsTitle, d.totalLabel, d.totalsNote, JSON.stringify(d.totalRows)]);
  await q(`UPDATE quotes SET auto_invoice=$2, auto_invoice_cents=$3 WHERE id=$1`, [cur.id, d.autoInvoice, d.autoCents]); r.rows[0].auto_invoice = d.autoInvoice; r.rows[0].auto_invoice_cents = d.autoCents;
  res.json({ quote: serialize(r.rows[0]) });
}));
api.post("/quotes/:id/send", wrap(async (req, res) => {
  const qt = (await q(`SELECT * FROM quotes WHERE id=$1`, [req.params.id])).rows[0];
  if (!qt) return res.status(404).json({ error: "Devis introuvable" });
  try { await mailer.quoteSend(qt, { message: (req.body || {}).message }); } catch (e) { return res.status(400).json({ error: e.message }); }
  await q(`UPDATE quotes SET sent_at=now() WHERE id=$1`, [qt.id]);
  res.json({ ok: true });
}));
api.post("/quotes/:id/status", wrap(async (req, res) => {
  const st = String((req.body || {}).status);
  if (!["envoye", "annule"].includes(st)) return res.status(400).json({ error: "Statut invalide" });
  const r = await q(`UPDATE quotes SET status=$2 WHERE id=$1 AND status<>'signe' RETURNING *`, [req.params.id, st]);
  if (!r.rows[0]) return res.status(409).json({ error: "Un devis signé ne peut plus changer de statut" });
  res.json({ quote: serialize(r.rows[0]) });
}));
api.post("/quotes/:id/invoice", wrap(async (req, res) => {
  const qt = (await q(`SELECT * FROM quotes WHERE id=$1`, [req.params.id])).rows[0];
  if (!qt) return res.status(404).json({ error: "Devis introuvable" });
  if (qt.invoice_id) return res.status(409).json({ error: "La facture de ce devis existe déjà" });
  try { const inv = await createInvoice(qt, { kind: "final" }); res.json({ invoice: { id: inv.id, number: inv.number, url: billing.invoiceUrl(inv) } }); }
  catch (e) { res.status(400).json({ error: e.message }); }
}));
// Tampon automatique (aperçu dans les réglages)
api.get("/quotes/stamp.svg", wrap(async (req, res) => {
  res.type("image/svg+xml").setHeader("Cache-Control", "no-store");
  res.send(quoteDoc.stampSvg({ ...(await billing.getBilling()), ...(req.query.company ? { company: String(req.query.company).slice(0, 80) } : {}), ...(req.query.registration ? { registration: String(req.query.registration).slice(0, 200) } : {}) }).replace("<svg ", '<svg width="320" height="320" '));
}));

// Rédaction assistée : un brief → objet, prestations, mise en page
const AI_SYSTEM = `Tu rédiges des devis commerciaux en français pour une petite agence, dans un style clair, concret et premium : phrases courtes, bénéfices pour le client, pas de jargon, pas de superlatifs creux, pas de promesses chiffrées non garanties.
Réponds UNIQUEMENT avec un objet JSON valide, sans texte autour, de la forme :
{
 "title": "objet court du devis",
 "itemsTitle": "Ce que vous recevez",
 "items": [{"label":"prestation","sub":"précision facultative","benefit":"ce que cela apporte au client, une phrase","qty":1,"unit":397,"tag":""}],
 "totalLabel": "libellé du total, ex. Total du plan de 3 mois",
 "totalRows": [{"label":"ex. Gestion Google Ads, par mois","value":"397,00 €"}],
 "totalsNote": "phrase sous le total, facultative",
 "blocks": [
  {"type":"hero","data":{"eyebrow":"PLAN 90 JOURS","title":"accroche orientée résultat","text":"2 à 3 phrases","price":"397 €","period":"/ mois","lines":"ligne 1\\nligne 2 avec **gras**","badge":"Mise en place offerte"}},
  {"type":"highlights","data":{"items":[{"title":"Sans risque","text":"..."},{"title":"...","text":"..."},{"title":"...","text":"..."},{"title":"...","text":"..."}]}},
  {"type":"steps","data":{"title":"Les 3 mois","items":[{"label":"Mois 1","title":"...","text":"..."}]}},
  {"type":"guarantee","data":{"title":"Notre garantie","text":"... **phrase clé en gras** ..."}},
  {"type":"callout","data":{"title":"Non inclus : ...","lead":"phrase en gras","bullets":"puce 1\\npuce 2"}},
  {"type":"table","data":{"title":"...","intro":"...","rows":"Colonne A | Colonne B | Colonne C\\nvaleur | valeur | valeur","note":"..."}},
  {"type":"cards","data":{"items":[{"title":"...","bullets":"puce\\npuce"},{"title":"...","bullets":"puce"}]}},
  {"type":"text","data":{"title":"...","text":"..."}},
  {"type":"payment","data":{"title":"Choisissez votre paiement","intro":"...","items":[{"title":"Option 1 · En 1 fois","deposit":"100 %","bullets":"897 € à la signature"},{"title":"Option 2 · En 2 fois sans frais","deposit":"50 %","bullets":"..."}]}}
 ]
}
Règles : les montants "unit" sont en euros HT (nombre). Une prestation incluse ou offerte a "unit":0 et "tag":"Inclus" ou "Offert". N'invente aucun prix absent du brief : si le brief ne donne pas de prix, mets 0 et "tag":"À définir". Utilise seulement les blocs utiles au brief (souvent hero, highlights, steps ou guarantee, puis callout ou cards). Pas de bloc table sans données réelles. Bloc payment seulement si le brief propose plusieurs façons de payer : une option par façon de payer, "deposit" = ce qui est réglé à la signature, en % du total ("50 %") ou en euros ("299 €").`;
api.post("/quotes/ai", wrap(async (req, res) => {
  if (!config.anthropicApiKey) return res.status(400).json({ error: "Rédaction IA indisponible : ANTHROPIC_API_KEY manquant" });
  const b = req.body || {};
  const brief = String(b.brief || "").trim().slice(0, 6000);
  if (brief.length < 15) return res.status(400).json({ error: "Décris l'offre en quelques phrases (prestations, prix, durée, client)" });
  const bill = await billing.getBilling();
  const user = `Émetteur : ${bill.company}${bill.tagline ? ` (${bill.tagline})` : ""}.\nClient : ${[b.client && b.client.company, b.client && b.client.name].filter(Boolean).join(", ") || "non précisé"}.\nTVA : ${Number(b.vatRate) ? b.vatRate + " %" : "non applicable"}.\n\nBrief :\n${brief}`;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", headers: { "x-api-key": config.anthropicApiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: config.anthropicModel, max_tokens: 4000, system: AI_SYSTEM, messages: [{ role: "user", content: user }] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return res.status(502).json({ error: "IA indisponible : " + ((j.error && j.error.message) || r.status) });
  const txt = (j.content || []).map((x) => x.text || "").join("");
  let out; try { out = JSON.parse(txt.slice(txt.indexOf("{"), txt.lastIndexOf("}") + 1)); } catch { return res.status(502).json({ error: "Réponse de l'IA illisible, réessaie" }); }
  res.json({
    title: S(out.title, 200), itemsTitle: S(out.itemsTitle, 80), totalLabel: S(out.totalLabel, 80), totalsNote: S(out.totalsNote, 600), totalRows: cleanRows(out.totalRows),
    items: (Array.isArray(out.items) ? out.items : []).slice(0, 30).map((it) => ({ label: S(it.label, 300), sub: S(it.sub, 200), benefit: S(it.benefit, 600), qty: Number(it.qty) || 1, unit: Number(it.unit) || 0, tag: S(it.tag, 30) })),
    blocks: cleanBlocks(out.blocks),
  });
}));

api.delete("/quotes/:id", wrap(async (req, res) => {
  const r = await q(`DELETE FROM quotes WHERE id=$1 AND status<>'signe' RETURNING id`, [req.params.id]);
  if (!r.rows[0]) return res.status(409).json({ error: "Un devis signé se conserve : il ne peut pas être supprimé" });
  res.json({ ok: true });
}));

/* ---------- Page publique : consulter et signer ---------- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (c, cur = "eur") => new Intl.NumberFormat("fr-FR", { style: "currency", currency: cur.toUpperCase() }).format((c || 0) / 100).replace(/\u202f/g, "\u00a0");
const day = (d) => (d ? new Date(d).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" }) : "");
const when = (d) => (d ? new Date(d).toLocaleString("fr-FR", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" }) : "");
const nl = (s) => esc(s).replace(/\n/g, "<br>");

function page(qt, b, extra = {}) {
  const accent = b.accent || "#1877F2";
  const c = qt.client || {};
  const signed = qt.status === "signe", isExpired = expired(qt);
  const canSign = qt.status === "envoye" && !isExpired;
  const depositCents = Math.round((qt.subtotal_cents * qt.deposit_pct) / 100 * (1 + Number(qt.vat_rate) / 100));
  const autoCents = qt.auto_invoice === "total" ? qt.total_cents : qt.auto_invoice_cents || 0;
  const pdf = `/devis/${esc(qt.token)}/pdf`;
  const doc = quoteDoc.render(qt, b, { expired: isExpired, interactive: canSign, signatureUrl: signed ? `/devis/${esc(qt.token)}/signature.png` : null });
  const hasPay = !!quoteDoc.payBlockOf(qt);
  const signForm = canSign ? `
  <section class="signer" id="signer" aria-labelledby="sg-h">
    <h2 id="sg-h">Signer le devis</h2>
    <p class="muted">Relisez le devis, puis signez avec le doigt ou la souris. Votre signature électronique a la même valeur qu'une signature sur papier.</p>
    <form id="sg-form" novalidate>
      <div class="row2">
        <label>Nom et prénom du signataire<input id="sg-name" name="name" autocomplete="name" required value="${esc(c.name || "")}"></label>
        <label>Email (pour recevoir votre exemplaire)<input id="sg-email" name="email" type="email" autocomplete="email" value="${esc(c.email || "")}"></label>
      </div>
      <div class="padwrap"><canvas id="sg-pad" aria-label="Zone de signature : signez avec le doigt ou la souris" role="img"></canvas><span class="padhint" id="sg-hint">Signez ici</span><button type="button" class="clr" id="sg-clear">Effacer</button></div>
      <label class="chk"><input type="checkbox" id="sg-ok" required> <span>Bon pour accord : j'accepte le devis n° ${esc(qt.number)} d'un montant de <b>${money(qt.total_cents)}</b>${qt.auto_invoice ? `, avec une facture de ${money(autoCents)} émise à la signature` : hasPay ? `<span id="sg-dep">, avec l'option de paiement que je choisis plus haut</span>` : qt.deposit_pct ? `, avec un acompte de ${qt.deposit_pct} % (${money(depositCents)}) à la signature` : ""}, ainsi que ses conditions.</span></label>
      <p class="err" id="sg-err" role="alert"></p>
      <button class="go" type="submit" id="sg-go">Signer le devis</button>
      <p class="tiny">En signant, la date, l'heure, votre adresse IP et une empreinte unique du devis sont enregistrées pour garantir son authenticité.</p>
    </form>
    <button type="button" class="refuse" id="sg-refuse">Je ne souhaite pas donner suite</button>
  </section>` : "";
  const done = signed ? `<div class="donebox"><div><b>Devis signé${qt.signer_name ? ` par ${esc(qt.signer_name)}` : ""}.</b><p>Le ${when(qt.signed_at)}. Merci pour votre confiance !</p></div>
      <div class="acts">${extra.depositUrl && extra.depositStatus !== "payee" ? `<a class="go sm" href="${esc(extra.depositUrl)}">Régler l'acompte (${money(extra.depositTotal)})</a>` : extra.depositStatus === "payee" ? `<span class="paid">Acompte réglé ✓</span>` : ""}<a class="dl" href="${pdf}">Télécharger le devis signé (PDF)</a></div></div>` : "";
  const cta = canSign ? `<a class="jump" href="#signer">Signer le devis</a>` : "";
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Devis ${esc(qt.number)} — ${esc(b.company)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
:root{--a:${accent};--ink:#0B1220;--mut:#5B6475;--line:#E4E7EE;--soft:#F5F7FB}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;background:#E9EDF4;color:var(--ink);font:15px/1.55 Inter,system-ui,-apple-system,"Segoe UI",sans-serif}
.wrap{max-width:900px;margin:0 auto;padding:32px 20px 96px}
.muted{color:var(--mut)}
.flash{background:#E9F8F0;color:#11643C;border:1px solid #BDE8D0;border-radius:12px;padding:12px 16px;margin-bottom:18px;font-weight:500}
${doc.css}
.signer{margin-top:22px;background:#fff;border:1px solid var(--line);border-radius:18px;padding:28px 32px;box-shadow:0 12px 40px rgba(11,18,32,.06);scroll-margin-top:20px}
.signer h2{margin:0 0 4px;font-size:20px;letter-spacing:-.01em}.signer>p{margin:0 0 18px;font-size:14px}
.row2{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.signer label{display:block;font-size:13px;font-weight:600;color:var(--ink)}
.signer input:not([type=checkbox]){display:block;width:100%;margin-top:6px;height:46px;border:1px solid var(--line);border-radius:10px;padding:0 12px;font:16px Inter,system-ui,sans-serif;color:var(--ink);background:#fff}
.signer input:focus{outline:2px solid var(--a);outline-offset:1px}
.padwrap{position:relative;margin:16px 0 14px}
#sg-pad{display:block;width:100%;height:200px;border:1.5px dashed #B8C0CF;border-radius:14px;background:#FBFCFE;touch-action:none;cursor:crosshair}
.padwrap.has #sg-pad{border-style:solid;border-color:var(--a)}
.padhint{position:absolute;inset:0;display:grid;place-items:center;color:#9AA3B2;font-size:15px;pointer-events:none}
.padwrap.has .padhint{display:none}
.clr{position:absolute;right:10px;top:10px;border:1px solid var(--line);background:#fff;border-radius:8px;padding:6px 10px;font:500 12.5px Inter,system-ui,sans-serif;cursor:pointer}
.chk{display:flex!important;gap:10px;align-items:flex-start;font-weight:400!important;font-size:14px!important;line-height:1.5}
.chk input{width:20px;height:20px;margin:1px 0 0;flex:none;accent-color:var(--a)}
.err{color:#A12A2A;font-size:13.5px;min-height:18px;margin:10px 0 6px}
.go{appearance:none;border:0;background:var(--a);color:#fff;font:600 16px Inter,system-ui,sans-serif;padding:16px 34px;border-radius:12px;cursor:pointer;width:100%;box-shadow:0 6px 18px color-mix(in srgb,var(--a) 35%,transparent);text-decoration:none;display:inline-block;text-align:center}
.go.sm{width:auto;padding:12px 18px;font-size:14px}
.go:disabled{opacity:.6;cursor:wait}.go:focus-visible,.dl:focus-visible,.jump:focus-visible{outline:3px solid var(--ink);outline-offset:3px}
.tiny{font-size:12px;color:var(--mut);margin:10px 0 0;text-align:center}
.refuse{display:block;margin:14px auto 0;background:none;border:0;color:var(--mut);text-decoration:underline;font:13px Inter,system-ui,sans-serif;cursor:pointer}
.donebox{margin:0 0 20px;background:#E9F8F0;border:1px solid #BDE8D0;color:#11643C;border-radius:14px;padding:20px 24px;display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap}
.donebox p{margin:4px 0 0;font-size:13.5px}.acts{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.dl{display:inline-block;background:#11643C;color:#fff;text-decoration:none;font:600 14px Inter,system-ui,sans-serif;padding:12px 18px;border-radius:10px}
.paid{font-weight:600}
.tools{display:flex;justify-content:center;gap:10px;margin-top:18px}
.tools a{text-decoration:none;border:1px solid var(--line);background:#fff;color:var(--ink);border-radius:10px;padding:10px 16px;font:500 13.5px Inter,system-ui,sans-serif}
.jump{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:5;background:var(--a);color:#fff;text-decoration:none;font:700 15px Inter,system-ui,sans-serif;padding:14px 28px;border-radius:999px;box-shadow:0 12px 30px -8px color-mix(in srgb,var(--a) 70%,transparent)}
.jump.hide{opacity:0;pointer-events:none}
@media (max-width:680px){.wrap{padding:12px 10px 96px}.signer{padding:22px 18px}.row2{grid-template-columns:1fr}.donebox{flex-direction:column;align-items:stretch;text-align:center}.acts{justify-content:center}}
@media print{body{background:#fff}.wrap{padding:0;max-width:none}.signer,.tools,.flash,.donebox,.jump{display:none}.q-doc{box-shadow:none;border-radius:0}}
</style></head><body><main class="wrap">
${extra.flash ? `<div class="flash" role="status">${esc(extra.flash)}</div>` : ""}
${done}
${doc.html}
${signForm}
<div class="tools"><a href="${pdf}">Télécharger le devis (PDF)</a></div>
</main>
${cta}
${canSign ? `<script>(function(){var j=document.querySelector(".jump"),s=document.getElementById("signer");if(!j||!("IntersectionObserver" in window))return;new IntersectionObserver(function(e){j.classList.toggle("hide",e[0].isIntersecting)}).observe(s)})();</script>` : ""}
${canSign ? `<script>
(function(){
  var cv=document.getElementById("sg-pad"),wrap=cv.parentNode,ctx,drawing=false,has=false,last=null,pts=0;
  function size(){var r=cv.getBoundingClientRect(),d=window.devicePixelRatio||1;var img=has?cv.toDataURL():null;cv.width=r.width*d;cv.height=r.height*d;ctx=cv.getContext("2d");ctx.scale(d,d);ctx.lineCap="round";ctx.lineJoin="round";ctx.strokeStyle="#0B1A4A";ctx.lineWidth=2.4;if(img){var i=new Image();i.onload=function(){ctx.drawImage(i,0,0,r.width,r.height)};i.src=img;}}
  size();window.addEventListener("resize",size);
  function p(e){var r=cv.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top}}
  cv.addEventListener("pointerdown",function(e){drawing=true;last=p(e);cv.setPointerCapture(e.pointerId);ctx.beginPath();ctx.arc(last.x,last.y,1.1,0,7);ctx.fillStyle="#0B1A4A";ctx.fill();e.preventDefault()});
  cv.addEventListener("pointermove",function(e){if(!drawing)return;var q=p(e);ctx.beginPath();ctx.moveTo(last.x,last.y);ctx.lineTo(q.x,q.y);ctx.stroke();last=q;pts++;if(pts>8&&!has){has=true;wrap.classList.add("has")}e.preventDefault()});
  ["pointerup","pointercancel","pointerleave"].forEach(function(t){cv.addEventListener(t,function(){drawing=false})});
  document.getElementById("sg-clear").onclick=function(){ctx.clearRect(0,0,cv.width,cv.height);has=false;pts=0;wrap.classList.remove("has")};
  function trimmed(){var w=cv.width,h=cv.height,d=ctx.getImageData(0,0,w,h).data,x0=w,y0=h,x1=0,y1=0;for(var y=0;y<h;y+=2)for(var x=0;x<w;x+=2){if(d[(y*w+x)*4+3]>10){if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y}}
    if(x1<=x0)return cv.toDataURL("image/png");var m=12;x0=Math.max(0,x0-m);y0=Math.max(0,y0-m);x1=Math.min(w,x1+m);y1=Math.min(h,y1+m);var o=document.createElement("canvas");o.width=x1-x0;o.height=y1-y0;o.getContext("2d").drawImage(cv,x0,y0,o.width,o.height,0,0,o.width,o.height);return o.toDataURL("image/png")}
  var f=document.getElementById("sg-form"),err=document.getElementById("sg-err"),go=document.getElementById("sg-go");
  var opts=document.querySelectorAll('input[name="q-pay"]'),dep=document.getElementById("q-dep"),sgd=document.getElementById("sg-dep");
  function eur(c){return(c/100).toLocaleString("fr-FR",{style:"currency",currency:"EUR"}).replace(/\u202f/g,"\u00a0")}
  function pick(){var x=document.querySelector('input[name="q-pay"]:checked');if(!x)return null;var c=Number(x.getAttribute("data-dep"))||0,l=x.getAttribute("data-label");
    opts.forEach(function(o){o.closest(".q-opt").classList.toggle("on",o.checked)});
    if(dep)dep.textContent=c?eur(c):"Aucun";
    if(sgd)sgd.textContent=", avec l\u2019option \u00ab "+l+" \u00bb"+(c?" : "+eur(c)+" \u00e0 r\u00e9gler \u00e0 la signature":"");
    return Number(x.value)}
  opts.forEach(function(o){o.addEventListener("change",function(){pick();err.textContent=""})});
  f.addEventListener("submit",async function(e){e.preventDefault();err.textContent="";
    var name=document.getElementById("sg-name").value.trim();
    if(name.length<3){err.textContent="Indiquez votre nom et prénom.";document.getElementById("sg-name").focus();return}
    if(!has){err.textContent="Signez dans le cadre avec le doigt ou la souris.";return}
    var choice=opts.length?pick():null;
    if(opts.length&&choice===null){err.textContent="Choisissez votre option de paiement dans le devis (cliquez sur l\u2019une des options).";document.getElementById("q-pay").scrollIntoView({behavior:"smooth",block:"center"});return}
    if(!document.getElementById("sg-ok").checked){err.textContent="Cochez « Bon pour accord » pour valider.";return}
    go.disabled=true;go.textContent="Signature en cours…";
    try{var r=await fetch(location.pathname+"/signer",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:name,email:document.getElementById("sg-email").value.trim(),signature:trimmed(),accept:true,payment:choice})});
      var j=await r.json().catch(function(){return{}});if(!r.ok)throw new Error(j.error||"Signature impossible");
      location.replace(j.next||location.pathname+"?signe=1");
    }catch(x){err.textContent=x.message;go.disabled=false;go.textContent="Signer le devis"}
  });
  document.getElementById("sg-refuse").onclick=async function(){var why=prompt("Pouvez-vous nous dire pourquoi ? (facultatif)","");if(why===null)return;
    await fetch(location.pathname+"/refuser",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({reason:why})});location.reload()};
})();
</script>` : ""}
</body></html>`;
}

// PDF : même mise en page que la page web (Chromium), PDF simple en secours
async function pdfBuffer(qt, b) {
  const signatureUrl = qt.status === "signe" && qt.signature ? qt.signature : null;
  const doc = quoteDoc.render(qt, b, { pdf: true, expired: expired(qt), signatureUrl });
  const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>@page{size:A4;margin:14mm 0 16mm 0}@page:first{margin-top:0}html,body{margin:0;background:#fff}${doc.css}
.q-doc{font-size:12.5px}.q-band{padding:34px 16mm}.q-body{padding:26px 16mm 10px}</style></head><body>${doc.html}</body></html>`;
  const buf = await htmlPdf.render(html, { footerLeft: [b.company, b.registration].filter(Boolean).join(" · "), footerRight: [b.email, b.website].filter(Boolean).join(" · ") }).catch((e) => { console.warn("PDF devis (Chromium) :", e.message); return null; });
  if (buf) return buf;
  return new Promise((ok, ko) => { const d = quotePdf.render(qt, b); const parts = []; d.on("data", (x) => parts.push(x)); d.on("end", () => ok(Buffer.concat(parts))); d.on("error", ko); });
}

const notFound = (res) => res.status(404).send(`<!DOCTYPE html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>Devis introuvable</title><p style="font-family:system-ui;padding:40px">Ce devis n'existe pas ou a été supprimé.</p>`);
const clientIp = (req) => String(req.headers["x-client-ip"] || req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim().slice(0, 64);
const signLimit = new Map();

function publicRoutes(isOwner) {
  const r = express.Router();
  const find = async (token) => (await q(`SELECT * FROM quotes WHERE token=$1`, [token])).rows[0];
  r.get("/devis/:token", wrap(async (req, res) => {
    const qt = await find(req.params.token);
    res.setHeader("Cache-Control", "no-store"); res.setHeader("X-Robots-Tag", "noindex");
    if (!qt) return notFound(res);
    if (!qt.viewed_at && !isOwner(req)) {
      await q(`UPDATE quotes SET viewed_at=now() WHERE id=$1`, [qt.id]).catch(() => {});
      activity.log("quote_view", { leadId: qt.lead_id, title: `${who(qt)} a ouvert le devis ${qt.number}`, ref: `quote-view:${qt.id}` });
    }
    const extra = {};
    if (qt.deposit_invoice_id) {
      const inv = (await q(`SELECT token, status, total_cents FROM invoices WHERE id=$1`, [qt.deposit_invoice_id])).rows[0];
      if (inv) { extra.depositUrl = billing.invoiceUrl(inv); extra.depositStatus = inv.status; extra.depositTotal = inv.total_cents; }
    }
    if (req.query.signe && qt.status === "signe") extra.flash = "Merci, votre devis est signé. Un exemplaire vous a été envoyé par email.";
    res.send(page(qt, await billing.getBilling(), extra));
  }));
  r.post("/devis/:token/signer", express.json({ limit: "1mb" }), wrap(async (req, res) => {
    const ip = clientIp(req);
    const n = (signLimit.get(ip) || 0) + 1; signLimit.set(ip, n); setTimeout(() => signLimit.delete(ip), 10 * 60e3);
    if (n > 15) return res.status(429).json({ error: "Trop de tentatives, réessayez dans quelques minutes" });
    const qt = await find(req.params.token);
    if (!qt) return res.status(404).json({ error: "Devis introuvable" });
    if (qt.status === "signe") return res.json({ ok: true, next: `/devis/${qt.token}?signe=1` });
    if (qt.status !== "envoye") return res.status(409).json({ error: "Ce devis ne peut plus être signé" });
    if (expired(qt)) return res.status(409).json({ error: "Ce devis a expiré. Contactez-nous pour en recevoir un nouveau." });
    const b = req.body || {};
    const name = String(b.name || "").trim().slice(0, 120);
    const email = String(b.email || "").trim().slice(0, 200);
    if (name.length < 3) return res.status(400).json({ error: "Indiquez votre nom et prénom" });
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "Email invalide" });
    if (b.accept !== true) return res.status(400).json({ error: "Cochez « Bon pour accord »" });
    const sig = String(b.signature || "");
    if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(sig) || sig.length < 800 || sig.length > 900000) return res.status(400).json({ error: "Signature manquante" });
    let choice = null;
    const payBl = quoteDoc.payBlockOf(qt);
    if (payBl) {
      const opts = quoteDoc.payItems(payBl), i = Number(b.payment);
      if (!Number.isInteger(i) || !opts[i]) return res.status(400).json({ error: "Choisissez votre option de paiement dans le devis" });
      choice = { index: i, title: opts[i].title, deposit_cents: quoteDoc.depositCents(opts[i].deposit, qt.total_cents) };
    }
    const hash = fingerprint({ ...qt, payment_choice: choice });
    const up = await q(`UPDATE quotes SET status='signe', signed_at=now(), signer_name=$2, signer_email=NULLIF($3,''), signer_ip=$4, signer_ua=$5, signature=$6, doc_hash=$7, payment_choice=$8
      WHERE id=$1 AND status='envoye' RETURNING *`, [qt.id, name, email, ip, String(req.headers["user-agent"] || "").slice(0, 300), sig, hash, choice ? JSON.stringify(choice) : null]);
    const s = up.rows[0];
    if (!s) return res.status(409).json({ error: "Ce devis vient d'être modifié, rechargez la page" });
    if (email && !(s.client && s.client.email)) await q(`UPDATE quotes SET client = client || jsonb_build_object('email', $2::text) WHERE id=$1`, [s.id, email]).catch(() => {});
    await activity.log("quote_signed", { leadId: s.lead_id, title: `${who(s)} a signé le devis ${s.number}`, detail: [s.title, s.payment_choice && `Paiement choisi : ${s.payment_choice.title}`].filter(Boolean).join(" · "), amountCents: s.total_cents, ref: `quote-signed:${s.id}` });
    if (s.lead_id) {
      await q(`UPDATE leads SET stage='gagne', stage_at=CASE WHEN stage IS DISTINCT FROM 'gagne' THEN now() ELSE stage_at END,
        value=CASE WHEN COALESCE(value,0)=0 THEN $2 ELSE value END, updated_at=now() WHERE id=$1`, [s.lead_id, Math.round(s.total_cents / 100)]).catch(() => {});
      await activity.noteLead(s.lead_id, `Devis ${s.number} signé par ${name} : ${activity.euro(s.total_cents)}`);
    }
    let depositUrl = null, autoInv = null;
    if (s.auto_invoice) {
      try { autoInv = await createInvoice(s, { kind: "auto" }); depositUrl = billing.invoiceUrl(autoInv); }
      catch (e) { console.warn("Facture auto devis :", e.message); }
    } else if (s.payment_choice ? s.payment_choice.deposit_cents >= 50 : s.deposit_pct > 0) {
      try { const inv = await createInvoice(s, { kind: "deposit" }); depositUrl = billing.invoiceUrl(inv); }
      catch (e) { console.warn("Acompte devis :", e.message); }
    }
    const fresh = (await q(`SELECT * FROM quotes WHERE id=$1`, [s.id])).rows[0];
    const signedQt = { ...fresh, client: { ...fresh.client, email: fresh.client.email || email } };
    mailer.fire(async () => {
      await mailer.quoteSigned(signedQt, autoInv ? null : depositUrl);
      if (!autoInv) return;
      // Facture envoyée automatiquement au client dès la signature
      if (!signedQt.client.email) { await activity.noteLead(s.lead_id, `Facture ${autoInv.number} créée mais non envoyée : pas d'email client`).catch(() => {}); return; }
      try {
        await mailer.invoiceSend({ ...autoInv, client: signedQt.client }, { message: `Bonjour ${(name || "").split(" ")[0]},\n\nMerci pour votre signature du devis ${s.number}. Voici votre facture : vous pouvez la régler en un clic par carte bancaire.` });
        await q(`UPDATE quotes SET auto_invoice_sent_at=now() WHERE id=$1`, [s.id]);
        await activity.log("invoice", { leadId: s.lead_id, title: `Facture ${autoInv.number} envoyée automatiquement à ${signedQt.client.email}`, amountCents: autoInv.total_cents, ref: `invoice-autosent:${autoInv.id}` });
      } catch (e) { console.warn("Envoi facture auto :", e.message); }
    });
    res.json({ ok: true, next: depositUrl && stripe.enabled() ? depositUrl : `/devis/${s.token}?signe=1` });
  }));
  r.post("/devis/:token/refuser", express.json({ limit: "8kb" }), wrap(async (req, res) => {
    const qt = await find(req.params.token);
    if (!qt || qt.status !== "envoye") return res.status(409).json({ error: "Action impossible" });
    const reason = String((req.body || {}).reason || "").trim().slice(0, 500);
    await q(`UPDATE quotes SET status='refuse', refused_at=now(), refuse_reason=NULLIF($2,'') WHERE id=$1`, [qt.id, reason]);
    await activity.log("quote_refused", { leadId: qt.lead_id, title: `${who(qt)} a refusé le devis ${qt.number}`, detail: reason || null, ref: `quote-refused:${qt.id}` });
    if (qt.lead_id) await activity.noteLead(qt.lead_id, `Devis ${qt.number} refusé${reason ? ` : ${reason}` : ""}`);
    res.json({ ok: true });
  }));
  r.get("/devis/:token/signature.png", wrap(async (req, res) => {
    const qt = await find(req.params.token);
    const m = qt && /^data:image\/png;base64,(.+)$/.exec(qt.signature || "");
    if (!m) return res.status(404).end();
    res.setHeader("Content-Type", "image/png"); res.setHeader("Cache-Control", "private, max-age=86400");
    res.end(Buffer.from(m[1], "base64"));
  }));
  r.get("/devis/:token/pdf", wrap(async (req, res) => {
    const qt = await find(req.params.token);
    if (!qt) return res.status(404).send("Devis introuvable");
    res.setHeader("Content-Type", "application/pdf"); res.setHeader("Cache-Control", "no-store"); res.setHeader("X-Robots-Tag", "noindex");
    res.setHeader("Content-Disposition", `${req.query.voir ? "inline" : "attachment"}; filename="Devis-${qt.number.replace(/[^A-Za-z0-9-]/g, "")}${qt.status === "signe" ? "-signe" : ""}.pdf"`);
    res.end(await pdfBuffer(qt, await billing.getBilling()));
  }));
  return r;
}

module.exports = { migrate, api, publicRoutes };
