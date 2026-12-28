// Mise en page des devis (même rendu sur la page web et dans le PDF) : bandeau sombre, cartes, offre,
// prestations, totaux, encadrés, « Bon pour accord » avec tampon et signatures.
const fs = require("fs");
const path = require("path");

const MARK = (() => { try { return "data:image/svg+xml;base64," + fs.readFileSync(path.join(__dirname, "..", "public", "brand", "mark.svg")).toString("base64"); } catch { return null; } })();
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// **gras** autorisé dans les textes, le reste est échappé
const rich = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/\n/g, "<br>");
const money = (c) => new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format((c || 0) / 100).replace(/\u202f/g, "\u00a0");
const moneyShort = (c) => (c % 100 === 0 ? new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 }).format(c / 100) + " €" : money(c));
const day = (d) => (d ? new Date(d).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" }) : "");
const when = (d) => (d ? new Date(d).toLocaleString("fr-FR", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" }) : "");
const lines = (v) => (Array.isArray(v) ? v : String(v || "").split("\n")).map((x) => String(x).trim()).filter(Boolean);
// Acompte d'une option de paiement : « 100 % », « 33,33 % » (du total) ou « 299 € ». Renvoie des centimes.
function depositCents(spec, totalCents) {
  const t = String(spec || "").replace(/\s|\u00a0|\u202f/g, "").replace(",", ".");
  const n = parseFloat(t.replace(/[^0-9.]/g, ""));
  if (!isFinite(n) || n <= 0) return 0;
  const c = /%/.test(t) ? Math.round((totalCents * Math.min(100, n)) / 100) : Math.round(n * 100);
  return Math.max(0, Math.min(totalCents || c, c));
}
const payBlockOf = (qt) => (Array.isArray(qt.blocks) ? qt.blocks : []).find((x) => x && x.type === "payment" && (x.data && x.data.items || []).some((i) => i && i.title)) || null;
const payItems = (bl) => ((bl && bl.data && bl.data.items) || []).filter((x) => x && x.title).slice(0, 4);

/* ---------- Tampon rond automatique (comme un tampon encreur) ---------- */
function stampSvg(b, color = "#2346B8") {
  const company = String(b.company || "").toUpperCase();
  const reg = /n[°o]\s*([A-Z0-9 ]{4,})/i.exec(b.registration || "");
  const country = /royaume-uni/i.test(b.registration || "") ? "ROYAUME-UNI" : /france/i.test(b.registration || "") ? "FRANCE" : "";
  const bottom = (b.stampBottom || [reg ? `N° ${reg[1].trim()}` : "", country].filter(Boolean).join(" · ")).toUpperCase();
  const center = (b.stampCenter || String(b.company || "").split(/\s+/)[0] || "").toUpperCase().slice(0, 14);
  const pt = (r, deg) => { const t = (deg * Math.PI) / 180; return `${(80 + r * Math.cos(t)).toFixed(2)} ${(80 + r * Math.sin(t)).toFixed(2)}`; };
  // haut : de la gauche à la droite en passant par le haut ; bas : de la gauche à la droite en passant par le bas
  const top = `M ${pt(52, 168)} A 52 52 0 1 1 ${pt(52, 12)}`, bot = `M ${pt(64, 146)} A 64 64 0 0 0 ${pt(64, 34)}`;
  const topLen = (52 * Math.PI * 204) / 180, botLen = (64 * Math.PI * 112) / 180;
  // longueur imposée : même rendu quelle que soit la police disponible
  const fit = (t, size, avail) => ` textLength="${Math.min(avail, t.length * size * 0.7 + (t.length - 1) * 0.8).toFixed(1)}" lengthAdjust="spacingAndGlyphs"`;
  return `<svg class="stamp-svg" viewBox="0 0 160 160" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Tampon ${esc(b.company)}">
  <defs><path id="st-top" d="${top}"/><path id="st-bot" d="${bot}"/></defs>
  <g fill="none" stroke="${color}"><circle cx="80" cy="80" r="75" stroke-width="3"/><circle cx="80" cy="80" r="44" stroke-width="1.6"/></g>
  <g fill="${color}" font-family="Inter,Arial,sans-serif" font-weight="700" letter-spacing=".8">
    <text font-size="11"><textPath href="#st-top" startOffset="50%" text-anchor="middle"${fit(company, 11, topLen)}>${esc(company)}</textPath></text>
    <text font-size="9.5" font-weight="600"><textPath href="#st-bot" startOffset="50%" text-anchor="middle"${fit(bottom, 9.5, botLen)}>${esc(bottom)}</textPath></text>
    <circle cx="${pt(58, 157).split(" ")[0]}" cy="${pt(58, 157).split(" ")[1]}" r="1.6"/><circle cx="${pt(58, 23).split(" ")[0]}" cy="${pt(58, 23).split(" ")[1]}" r="1.6"/>
    <text x="80" y="102" font-size="${Math.min(11, (90 / Math.max(1, center.length)) * 1.5).toFixed(1)}" text-anchor="middle">${esc(center)}</text>
  </g>
  <g transform="translate(66 57) scale(1.17)" fill="none" stroke="${color}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></g>
</svg>`;
}
const stampHtml = (b) => (b.stamp ? `<img class="stamp-img" src="${b.stamp}" alt="Tampon de ${esc(b.company)}">` : stampSvg(b));

/* ---------- Blocs de présentation ---------- */
function block(bl, ctx) {
  const d = bl.data || {};
  switch (bl.type) {
    case "hero": return `<section class="q-hero"><div class="q-hero-l">${d.eyebrow ? `<p class="q-eyebrow">${esc(d.eyebrow)}</p>` : ""}${d.title ? `<h2>${rich(d.title)}</h2>` : ""}${d.text ? `<p class="q-hero-t">${rich(d.text)}</p>` : ""}</div>
      ${d.price ? `<div class="q-price"><div class="q-big">${esc(d.price)}${d.period ? `<small> ${esc(d.period)}</small>` : ""}</div>${lines(d.lines).map((l) => `<p>${rich(l)}</p>`).join("")}${d.badge ? `<span class="q-pill">${esc(d.badge)}</span>` : ""}</div>` : ""}</section>`;
    case "highlights": { const it = (d.items || []).filter((x) => x.title || x.text).slice(0, 4); return it.length ? `<section class="q-hl q-n${it.length}">${it.map((x) => `<div><b>${esc(x.title)}</b><p>${rich(x.text)}</p></div>`).join("")}</section>` : ""; }
    case "steps": { const it = (d.items || []).filter((x) => x.title || x.text).slice(0, 4); return it.length ? `<section class="q-sec">${d.title ? `<h3 class="q-h">${esc(d.title)}</h3>` : ""}<div class="q-steps q-n${it.length}">${it.map((x) => `<div>${x.label ? `<p class="q-eyebrow">${esc(x.label)}</p>` : ""}<b>${esc(x.title)}</b><p>${rich(x.text)}</p></div>`).join("")}</div></section>` : ""; }
    case "guarantee": return `<section class="q-guar">${d.title ? `<h3>${esc(d.title)}</h3>` : ""}<p>${rich(d.text)}</p></section>`;
    case "callout": return `<section class="q-call">${d.title ? `<h3>${esc(d.title)}</h3>` : ""}${d.lead ? `<p class="q-lead">${rich(d.lead)}</p>` : ""}${lines(d.bullets).length ? `<ul>${lines(d.bullets).map((l) => `<li>${rich(l)}</li>`).join("")}</ul>` : ""}</section>`;
    case "cards": { const it = (d.items || []).filter((x) => x.title || lines(x.bullets).length).slice(0, 3); return it.length ? `<section class="q-cards q-n${it.length}">${it.map((x) => `<div><h3>${esc(x.title)}</h3>${lines(x.bullets).length ? `<ul>${lines(x.bullets).map((l) => `<li>${rich(l)}</li>`).join("")}</ul>` : ""}</div>`).join("")}</section>` : ""; }
    case "text": return `<section class="q-sec">${d.title ? `<h3 class="q-h">${esc(d.title)}</h3>` : ""}<p class="q-p">${rich(d.text)}</p></section>`;
    case "table": {
      const rows = lines(d.rows).map((r) => r.split("|").map((c) => c.trim()));
      if (!rows.length) return "";
      const [head, ...body] = rows;
      return `<section class="q-sec">${d.title ? `<h3 class="q-h">${esc(d.title)}</h3>` : ""}${d.intro ? `<p class="q-p">${rich(d.intro)}</p>` : ""}
        <table class="q-tbl"><thead><tr>${head.map((h, i) => `<th${i && i >= head.length - 2 ? ' class="r"' : ""}>${esc(h)}</th>`).join("")}</tr></thead>
        <tbody>${body.map((r) => `<tr>${head.map((_, i) => `<td${i === 0 ? ' class="b"' : i >= head.length - 2 ? ' class="r b"' : ""}>${rich(r[i] || "")}</td>`).join("")}</tr>`).join("")}</tbody></table>
        ${d.note ? `<p class="q-note">${rich(d.note)}</p>` : ""}</section>`;
    }
    case "payment": {
      const it = payItems(bl);
      if (!it.length) return "";
      const ch = ctx.choice;
      return `<section class="q-sec q-pay" id="q-pay">${d.title ? `<h3 class="q-h">${esc(d.title)}</h3>` : ""}${d.intro ? `<p class="q-p">${rich(d.intro)}</p>` : ""}
        <div class="q-opts q-n${it.length}" role="radiogroup" aria-label="${esc(d.title || "Option de paiement")}">${it.map((x, i) => {
          const dep = depositCents(x.deposit, ctx.total), on = ch === i;
          return `<label class="q-opt${on ? " on" : ""}${ch != null && !on ? " off" : ""}"><input type="radio" name="q-pay" value="${i}" data-dep="${dep}" data-label="${esc(x.title)}" data-details="${esc(lines(x.bullets).join(" · "))}"${on ? " checked" : ""}${ctx.interactive ? "" : " disabled"}>
            <span class="q-opt-h"><span class="q-radio" aria-hidden="true"></span><b>${esc(x.title)}</b>${on && ch != null && !ctx.interactive ? `<em>Option choisie</em>` : ""}</span>
            ${lines(x.bullets).length ? `<ul>${lines(x.bullets).map((l) => `<li>${rich(l)}</li>`).join("")}</ul>` : ""}
            ${dep ? `<span class="q-opt-dep">À régler à la signature : <b>${money(dep)}</b></span>` : ""}</label>`;
        }).join("")}</div>
        ${ctx.interactive ? `<p class="q-note">Cliquez sur l'option qui vous convient : elle s'inscrit dans votre bon pour accord.</p>` : ""}</section>`;
    }
    case "pagebreak": return ctx.pdf ? `<div class="q-break"></div>` : "";
    default: return "";
  }
}
const BEFORE = new Set(["hero", "highlights", "steps", "guarantee"]);
const placeOf = (bl) => bl.place || (BEFORE.has(bl.type) ? "before" : "after");

/* ---------- Document complet ---------- */
function render(qt, b, opt = {}) {
  const accent = /^#[0-9a-fA-F]{6}$/.test(b.accent || "") ? b.accent : "#1877F2";
  const c = qt.client || {};
  const blocks = Array.isArray(qt.blocks) ? qt.blocks : [];
  const payBl = payBlockOf(qt);
  const choice = qt.payment_choice && Number.isInteger(qt.payment_choice.index) ? qt.payment_choice : null;
  const ctx = { pdf: !!opt.pdf, interactive: !!opt.interactive && !opt.pdf, total: qt.total_cents, choice: choice ? choice.index : null };
  const short = String(b.company || "").split(/\s+/)[0] || b.company;
  const vatRate = Number(qt.vat_rate) || 0;
  const items = (qt.items || []).map((it) => {
    const amount = Math.round(it.qty * it.unit_cents);
    const tag = it.tag || (amount === 0 ? "Inclus" : "");
    const val = tag ? `<span class="q-tag ${/offert|gratuit/i.test(tag) ? "free" : ""}">${esc(tag)}</span>` : it.qty !== 1 ? `${String(it.qty).replace(".", ",")} × ${money(it.unit_cents)}<br><b>${money(amount)}</b>` : `<b>${money(amount)}</b>`;
    return `<tr><td class="q-it"><b>${esc(it.label)}</b>${it.sub ? `<span>${esc(it.sub)}</span>` : ""}</td><td class="q-ben">${rich(it.benefit || "")}</td><td class="r q-amt">${val}</td></tr>`;
  }).join("");
  const anyBenefit = (qt.items || []).some((it) => it.benefit);
  const depositCents = Math.round((qt.subtotal_cents * (qt.deposit_pct || 0)) / 100 * (1 + vatRate / 100));
  const totalsRows = [
    ...(qt.total_rows || []).filter((r) => r && r.label).map((r) => [esc(r.label), esc(r.value)]),
    vatRate ? ["Total HT", money(qt.subtotal_cents)] : null,
    ["TVA", vatRate ? `${String(vatRate).replace(".", ",")} % · ${money(qt.vat_cents)}` : "non applicable"],
    payBl ? ["Paiement", choice ? esc(choice.title) : `<span id="q-dep">Selon l'option choisie</span>`]
      : qt.deposit_pct ? [`Acompte à la signature (${qt.deposit_pct} %)`, money(depositCents)] : null,
  ].filter(Boolean);
  const signed = qt.status === "signe";
  const st = signed ? ["Signé", "ok"] : qt.status === "refuse" ? ["Refusé", "off"] : qt.status === "annule" ? ["Annulé", "off"] : opt.expired ? ["Expiré", "late"] : null;
  const clientName = c.company || c.name || "le client";
  const sigClient = signed && opt.signatureUrl
    ? `<div class="q-sigimg"><img src="${opt.signatureUrl}" alt="Signature de ${esc(qt.signer_name)}"></div><p class="q-mut">Signé électroniquement par <b>${esc(qt.signer_name)}</b><br>le ${when(qt.signed_at)} · Bon pour accord</p>`
    : `<p class="q-mut">${esc([c.name, c.role].filter(Boolean).join(", "))}${c.name ? "<br>" : ""}Date, signature, mention « Bon pour accord »</p><div class="q-sigspace"></div>`;
  const before = blocks.filter((x) => placeOf(x) === "before").map((x) => block(x, ctx)).join("");
  const after = blocks.filter((x) => placeOf(x) === "after").map((x) => block(x, ctx)).join("");

  const html = `
<article class="q-doc${opt.pdf ? " is-pdf" : ""}" aria-label="Devis ${esc(qt.number)}">
  <header class="q-band">
    <div class="q-brand">${b.logo ? `<span class="q-logochip"><img src="${b.logo}" alt="${esc(b.company)}"></span>` : `${MARK ? `<img class="q-mark" src="${MARK}" alt="">` : ""}<div><div class="q-name">${esc(short)}</div>${b.tagline ? `<div class="q-tagline">${esc(b.tagline)}</div>` : ""}</div>`}</div>
    <div class="q-meta"><p class="q-eyebrow">Devis</p><h1>N° ${esc(qt.number)}</h1><p>Émis le ${day(qt.issue_date)}${qt.valid_until ? ` · Valable jusqu'au ${day(qt.valid_until)}` : ""}</p>${st ? `<span class="q-st ${st[1]}">${st[0]}${signed ? " le " + day(qt.signed_at) : ""}</span>` : ""}</div>
  </header>
  <div class="q-body">
    <section class="q-parties">
      <div class="q-card"><p class="q-eyebrow mut">Émetteur</p><b>${esc(b.company)}</b>${[b.registration, b.address, b.vatNumber ? "N° TVA : " + b.vatNumber : "", [b.email, b.website].filter(Boolean).join(" · "), b.phone].filter(Boolean).map((l) => `<p>${rich(l)}</p>`).join("")}</div>
      <div class="q-card q-client">${qt.client_logo ? `<img class="q-clogo" src="${qt.client_logo}" alt="">` : ""}<div><p class="q-eyebrow mut">Client</p><b>${esc(c.company || c.name)}</b>${c.company && c.name ? `<p>À l'attention de ${esc(c.name)}${c.role ? `, ${esc(c.role)}` : ""}</p>` : ""}${[c.address, c.vat ? "N° TVA : " + c.vat : "", c.email].filter(Boolean).map((l) => `<p>${rich(l)}</p>`).join("")}</div></div>
    </section>
    ${qt.title && !blocks.some((x) => x.type === "hero") ? `<h2 class="q-title">${esc(qt.title)}</h2>` : ""}
    ${before}
    <section class="q-sec q-items">
      <h3 class="q-h">${esc(qt.items_title || "Ce que vous recevez")}</h3>
      <table class="q-tbl q-lines"><thead><tr><th>Prestation</th><th>${anyBenefit ? "Ce que cela vous apporte" : ""}</th><th class="r">Montant</th></tr></thead><tbody>${items}</tbody></table>
      <div class="q-totals"><dl>${totalsRows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>
        <div class="q-total"><span>${esc(qt.total_label || (vatRate ? "Total TTC" : "Total"))}</span><b>${money(qt.total_cents)}</b></div></div>
      ${qt.totals_note ? `<p class="q-note">${rich(qt.totals_note)}</p>` : ""}
      ${b.vatMention && !vatRate ? `<p class="q-note">${esc(b.vatMention)}</p>` : ""}
    </section>
    ${after}
    ${qt.notes ? `<section class="q-sec"><h3 class="q-h">Note</h3><p class="q-p">${rich(qt.notes)}</p></section>` : ""}
    <section class="q-sec q-accord">
      <h3 class="q-h">Bon pour accord</h3>
      ${b.quoteTerms || qt.valid_until ? `<p class="q-p">${qt.valid_until ? `Offre valable jusqu'au ${day(qt.valid_until)}. ` : ""}${rich(b.quoteTerms || "")}</p>` : ""}
      <div class="q-sigs">
        <div class="q-sig"><b>Pour ${esc(clientName)}</b>${sigClient}</div>
        <div class="q-sig q-own"><div><b>Pour ${esc(b.company)}</b><p class="q-mut">${b.signerName ? esc(b.signerName) + "<br>" : ""}Fait le ${day(qt.issue_date)}</p>${b.ownerSignature ? `<img class="q-osig" src="${b.ownerSignature}" alt="Signature">` : ""}</div><div class="q-stamp">${stampHtml(b)}</div></div>
      </div>
      ${signed && qt.doc_hash ? `<p class="q-proof">Signature électronique : ${esc(qt.signer_name)}${qt.signer_email ? ` (${esc(qt.signer_email)})` : ""}, le ${when(qt.signed_at)}, depuis l'adresse IP ${esc(qt.signer_ip || "")}. Empreinte SHA-256 du devis signé : ${esc(qt.doc_hash)}</p>` : ""}
    </section>
  </div>
  ${opt.pdf ? "" : `<footer class="q-foot"><span>${esc([b.company, b.registration].filter(Boolean).join(" · "))}</span><span>${esc([b.email, b.website].filter(Boolean).join(" · "))}</span></footer>`}
</article>`;

  const css = `
.q-doc{--a:${accent};--ink:#0B1220;--mut:#5B6475;--line:#E4E7EE;--soft:#F3F5F9;background:#fff;color:var(--ink);font:14px/1.55 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;border-radius:18px;overflow:hidden;box-shadow:0 1px 2px rgba(11,18,32,.04),0 16px 48px rgba(11,18,32,.08);-webkit-print-color-adjust:exact;print-color-adjust:exact}
.q-doc *{box-sizing:border-box}
.q-doc p{margin:0}
.q-band{display:flex;justify-content:space-between;align-items:center;gap:24px;padding:40px 52px;color:#fff;background:radial-gradient(120% 160% at 100% 0%,color-mix(in srgb,var(--a) 55%,transparent) 0%,transparent 45%),linear-gradient(90deg,#05070C 0%,#070B16 60%,#0A1430 100%)}
.q-brand{display:flex;align-items:center;gap:16px}
.q-mark{width:48px;height:48px;border-radius:12px}
.q-name{font-weight:700;font-size:30px;letter-spacing:-.02em;line-height:1}
.q-tagline{font-size:11px;letter-spacing:.16em;text-transform:uppercase;color:#AEB7C8;margin-top:8px}
.q-logochip{display:inline-flex;background:#fff;border-radius:12px;padding:10px 14px}.q-logochip img{height:34px;width:auto;display:block}
.q-meta{text-align:right}.q-meta h1{margin:4px 0 6px;font-size:28px;letter-spacing:-.02em;line-height:1.15}.q-meta p{color:#C9D1DF;font-size:13px}
.q-eyebrow{font-size:11.5px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--a)}
.q-eyebrow.mut{color:var(--mut)}
.q-st{display:inline-block;margin-top:10px;font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px;background:#fff;color:var(--ink)}
.q-st.ok{background:#DDF5E7;color:#11643C}.q-st.late{background:#FDECEC;color:#A12A2A}.q-st.off{background:#E9ECF2;color:var(--mut)}
.q-body{padding:36px 52px 40px}
.q-parties{display:grid;grid-template-columns:1fr 1fr;gap:22px}
.q-card{border:1px solid var(--line);border-radius:14px;padding:22px 24px}
.q-card b{display:block;font-size:16px;margin:10px 0 4px}.q-card p{color:#2B3445;font-size:13.5px}
.q-client{display:flex;gap:16px;align-items:center}.q-clogo{width:76px;height:76px;object-fit:contain;border-radius:12px;flex:none}
.q-title{font-size:22px;letter-spacing:-.02em;margin:30px 0 0}
.q-hero{margin-top:28px;display:grid;grid-template-columns:1.35fr 1fr;gap:28px;align-items:center;padding:34px 36px;border-radius:18px;color:#fff;background:linear-gradient(115deg,#0A0F1C 0%,#0B1630 55%,color-mix(in srgb,var(--a) 55%,#0B1630) 100%)}
.q-hero h2{margin:8px 0 12px;font-size:28px;line-height:1.15;letter-spacing:-.02em}
.q-hero-t{color:#D3DAE6;font-size:14px}
.q-price{text-align:center;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.06);border-radius:16px;padding:24px 18px}
.q-big{font-size:48px;font-weight:800;letter-spacing:-.03em;line-height:1}.q-big small{font-size:17px;font-weight:500;color:#C9D1DF;letter-spacing:0}
.q-price p{color:#C9D1DF;font-size:13px;margin-top:8px}.q-price p b{color:#fff}
.q-pill{display:inline-block;margin-top:12px;background:#D9F86B;color:#0B1220;font-weight:700;font-size:12.5px;padding:6px 14px;border-radius:999px}
.q-hl{display:grid;gap:12px;margin-top:20px}.q-hl.q-n4{grid-template-columns:repeat(4,1fr)}.q-hl.q-n3{grid-template-columns:repeat(3,1fr)}.q-hl.q-n2{grid-template-columns:repeat(2,1fr)}
.q-hl div{background:var(--soft);border-radius:12px;padding:16px}.q-hl b{font-size:14px}.q-hl p{font-size:13px;color:#2B3445;margin-top:4px}
.q-sec{margin-top:34px}
.q-h{display:flex;align-items:center;gap:12px;margin:0 0 14px;font-size:20px;letter-spacing:-.015em}
.q-h::before{content:"";width:5px;height:22px;border-radius:3px;background:var(--a)}
.q-steps{display:grid;gap:14px}.q-steps.q-n3{grid-template-columns:repeat(3,1fr)}.q-steps.q-n4{grid-template-columns:repeat(4,1fr)}.q-steps.q-n2{grid-template-columns:repeat(2,1fr)}
.q-steps div{border:1px solid var(--line);border-radius:12px;padding:16px 18px}.q-steps b{display:block;margin:4px 0 2px}.q-steps p:last-child{font-size:13px;color:#2B3445}
.q-guar{margin-top:24px;border-radius:16px;padding:24px 28px;color:#fff;background:linear-gradient(100deg,#0B2C6B 0%,var(--a) 100%)}
.q-guar h3{margin:0 0 6px;font-size:17px}.q-guar p{color:#E6EEFF;font-size:13.5px}.q-guar b{color:#fff;font-size:15px}
.q-tbl{width:100%;border-collapse:collapse;font-size:13.5px}
.q-tbl th{font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--mut);text-align:left;padding:10px 12px;border-bottom:2px solid var(--ink)}
.q-tbl td{padding:14px 12px;border-bottom:1px solid var(--line);vertical-align:top}
.q-tbl .r{text-align:right}.q-tbl td.b{font-weight:700}
.q-lines .q-it{width:30%}.q-lines .q-it b{display:block}.q-lines .q-it span{display:block;color:var(--mut);font-size:12.5px;margin-top:2px}
.q-lines .q-ben{color:#2B3445}.q-amt{white-space:nowrap;width:120px}
.q-tag{font-weight:700}.q-tag.free{color:#12A150}
.q-totals{margin:18px 0 0 auto;width:min(390px,100%)}
.q-totals dl{margin:0}.q-totals dl div{display:flex;justify-content:space-between;gap:16px;padding:9px 0;border-bottom:1px solid var(--line)}
.q-totals dt{color:#2B3445}.q-totals dd{margin:0;font-weight:700;text-align:right}
.q-total{margin-top:10px;display:flex;justify-content:space-between;align-items:center;background:#05070C;color:#fff;border-radius:12px;padding:16px 20px}
.q-total b{font-size:24px;letter-spacing:-.02em}
.q-note{color:var(--mut);font-size:12.5px;margin-top:12px}
.q-p{color:#2B3445}
.q-call{margin-top:26px;border:2px solid var(--ink);background:#FFFBEA;border-radius:16px;padding:20px 24px}
.q-call h3{margin:0 0 6px;font-size:16px}.q-lead{font-weight:700;margin-bottom:6px}
.q-call ul,.q-cards ul{margin:6px 0 0;padding-left:18px}.q-call li,.q-cards li{margin:3px 0;color:#2B3445}
.q-cards{display:grid;gap:18px;margin-top:26px}.q-cards.q-n2{grid-template-columns:1fr 1fr}.q-cards.q-n3{grid-template-columns:repeat(3,1fr)}
.q-cards div{background:var(--soft);border-radius:14px;padding:20px 22px}.q-cards h3{margin:0;font-size:15px}
.q-sigs{display:grid;grid-template-columns:1fr 1fr;gap:22px;margin-top:16px}
.q-sig{border:1.5px solid var(--ink);border-radius:14px;padding:20px 22px;min-height:150px}
.q-sig>b,.q-own b{display:block;margin-bottom:6px}
.q-mut{color:var(--mut);font-size:13px}
.q-sigspace{height:44px}
.q-sigimg img{max-height:80px;max-width:100%;display:block;margin:4px 0 8px}
.q-own{display:flex;justify-content:space-between;gap:12px}
.q-osig{display:block;max-height:58px;max-width:160px;margin-top:8px}
.q-stamp{flex:none;width:118px;height:118px;transform:rotate(-8deg);opacity:.92}
.q-stamp .stamp-svg,.q-stamp .stamp-img{width:100%;height:100%;object-fit:contain;display:block}
.q-proof{margin-top:14px;font-size:11px;color:var(--mut);word-break:break-all}
.q-foot{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;border-top:1px solid var(--line);margin:0 52px;padding:16px 0 24px;font-size:11.5px;color:var(--mut)}
.q-opts{display:grid;gap:14px}.q-opts.q-n2{grid-template-columns:1fr 1fr}.q-opts.q-n3{grid-template-columns:repeat(3,1fr)}.q-opts.q-n4{grid-template-columns:repeat(2,1fr)}
.q-opt{position:relative;display:flex;flex-direction:column;gap:8px;border:2px solid var(--line);border-radius:14px;padding:18px 18px 16px;background:#fff;cursor:pointer;transition:border-color .15s,box-shadow .15s,transform .15s}
.q-opt input{position:absolute;opacity:0;pointer-events:none}
.q-opt:hover{border-color:color-mix(in srgb,var(--a) 45%,var(--line))}
.q-opt:has(input:focus-visible){outline:3px solid color-mix(in srgb,var(--a) 45%,transparent);outline-offset:2px}
.q-opt.on,.q-opt:has(input:checked){border-color:var(--a);box-shadow:0 0 0 3px color-mix(in srgb,var(--a) 18%,transparent);background:color-mix(in srgb,var(--a) 4%,#fff)}
.q-opt.off{opacity:.55}
.q-opt-h{display:flex;align-items:center;gap:10px}.q-opt-h b{font-size:15px}.q-opt-h em{margin-left:auto;font-style:normal;font-size:11px;font-weight:700;color:#11643C;background:#DDF5E7;padding:3px 8px;border-radius:999px}
.q-radio{flex:none;width:18px;height:18px;border-radius:50%;border:2px solid #B7BECC;background:#fff}
.q-opt.on .q-radio,.q-opt:has(input:checked) .q-radio{border-color:var(--a);background:radial-gradient(circle,var(--a) 0 45%,#fff 50%)}
.q-opt ul{margin:0;padding-left:18px}.q-opt li{margin:2px 0;color:#2B3445;font-size:13.5px}
.q-opt-dep{margin-top:auto;padding-top:10px;border-top:1px dashed var(--line);font-size:13px;color:var(--mut)}.q-opt-dep b{color:var(--ink)}
.q-opt input:disabled{cursor:default}
.q-break{break-after:page;height:0}
.q-sec,.q-hero,.q-hl,.q-guar,.q-call,.q-cards,.q-sigs,.q-totals,.q-steps,.q-card{break-inside:avoid}
.q-tbl tr{break-inside:avoid}
.is-pdf{border-radius:0;box-shadow:none}
@media (max-width:720px){
  .q-band{flex-direction:column;align-items:flex-start;padding:28px 22px}.q-meta{text-align:left}.q-name{font-size:24px}
  .q-body{padding:22px}.q-parties,.q-hero,.q-sigs,.q-cards.q-n2,.q-cards.q-n3,.q-opts.q-n2,.q-opts.q-n3,.q-opts.q-n4{grid-template-columns:1fr}
  .q-hero{padding:24px}.q-hero h2{font-size:23px}.q-big{font-size:40px}
  .q-hl.q-n4,.q-hl.q-n3,.q-steps.q-n3,.q-steps.q-n4{grid-template-columns:1fr 1fr}
  .q-lines thead th:nth-child(2),.q-lines .q-ben{display:none}.q-lines .q-it{width:auto}
  .q-tbl{font-size:12.5px}.q-tbl th,.q-tbl td{padding:10px 6px}
  .q-foot{margin:0 22px}
}`;
  return { html, css };
}

module.exports = { render, stampSvg, depositCents, payBlockOf, payItems };
