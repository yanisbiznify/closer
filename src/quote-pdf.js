// PDF de secours (si Chromium n'est pas disponible) : sobre, avec lignes, totaux, tampon importé et signatures
const PDFDocument = require("pdfkit");

const clean = (s) => String(s ?? "").replace(/[  ]/g, " ").replace(/[’]/g, "'").replace(/\*\*/g, "");
const money = (c) => clean(new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format((c || 0) / 100));
const day = (d) => (d ? clean(new Date(d).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" })) : "");
const img = (dataUrl) => { const m = /^data:image\/(png|jpe?g);base64,(.+)$/.exec(dataUrl || ""); return m ? Buffer.from(m[2], "base64") : null; };

function render(qt, b) {
  const doc = new PDFDocument({ size: "A4", margin: 48, bufferPages: true, info: { Title: `Devis ${qt.number}`, Author: b.company } });
  const accent = /^#[0-9a-fA-F]{6}$/.test(b.accent || "") ? b.accent : "#1877F2";
  const INK = "#0B1220", MUT = "#5B6475", LINE = "#E4E7EE";
  const W = doc.page.width, L = 48, R = W - 48, CW = R - L;
  const c = qt.client || {};
  doc.rect(0, 0, W, 96).fill("#070B16");
  doc.font("Helvetica-Bold").fontSize(22).fillColor("#FFFFFF").text(clean(String(b.company || "").split(/\s+/)[0]), L, 36);
  doc.font("Helvetica-Bold").fontSize(9).fillColor(accent).text("DEVIS", L, 30, { width: CW, align: "right", characterSpacing: 1.5 });
  doc.font("Helvetica-Bold").fontSize(18).fillColor("#FFFFFF").text(`N° ${clean(qt.number)}`, L, 44, { width: CW, align: "right" });
  doc.font("Helvetica").fontSize(9).fillColor("#C9D1DF").text(`Émis le ${day(qt.issue_date)}${qt.valid_until ? ` · Valable jusqu'au ${day(qt.valid_until)}` : ""}`, L, 68, { width: CW, align: "right" });
  let y = 122;
  const box = (x, title, ls) => {
    doc.font("Helvetica-Bold").fontSize(8).fillColor(MUT).text(title, x, y, { characterSpacing: 1 });
    let yy = y + 14;
    ls.filter(Boolean).forEach((l, i) => { doc.font(i ? "Helvetica" : "Helvetica-Bold").fontSize(i ? 9.5 : 11).fillColor(i ? "#2B3445" : INK).text(clean(l), x, yy, { width: CW / 2 - 16 }); yy = doc.y + 2; });
    return yy;
  };
  y = Math.max(box(L, "ÉMETTEUR", [b.company, b.registration, b.address, [b.email, b.website].filter(Boolean).join(" · ")]), box(L + CW / 2 + 8, "CLIENT", [c.company || c.name, c.company && c.name ? `À l'attention de ${c.name}` : "", c.address, c.email])) + 20;
  if (qt.title) { doc.font("Helvetica-Bold").fontSize(14).fillColor(INK).text(clean(qt.title), L, y, { width: CW }); y = doc.y + 12; }
  doc.font("Helvetica-Bold").fontSize(8).fillColor(MUT).text("PRESTATION", L, y).text("MONTANT", L, y, { width: CW, align: "right" });
  y += 14; doc.moveTo(L, y).lineTo(R, y).lineWidth(1.5).strokeColor(INK).stroke(); y += 8;
  for (const it of qt.items || []) {
    const amount = Math.round(it.qty * it.unit_cents);
    const right = it.tag || (amount === 0 ? "Inclus" : it.qty !== 1 ? `${String(it.qty).replace(".", ",")} × ${money(it.unit_cents)} = ${money(amount)}` : money(amount));
    const text = [it.label, it.sub, it.benefit].filter(Boolean).map(clean);
    const h = doc.font("Helvetica").fontSize(9.5).heightOfString(text.join("\n"), { width: CW - 150 }) + 4;
    if (y + h > doc.page.height - 120) { doc.addPage(); y = 60; }
    doc.font("Helvetica-Bold").fontSize(10).fillColor(INK).text(text[0], L, y, { width: CW - 150 });
    if (text.length > 1) doc.font("Helvetica").fontSize(9).fillColor(MUT).text(text.slice(1).join("\n"), L, doc.y + 1, { width: CW - 150 });
    doc.font("Helvetica-Bold").fontSize(10).fillColor(/offert/i.test(right) ? "#12A150" : INK).text(clean(right), R - 145, y, { width: 145, align: "right" });
    y = Math.max(doc.y, y + h) + 8; doc.moveTo(L, y - 4).lineTo(R, y - 4).lineWidth(1).strokeColor(LINE).stroke(); y += 4;
  }
  y += 8;
  const vat = Number(qt.vat_rate) || 0;
  const row = (k, v) => { doc.font("Helvetica").fontSize(10).fillColor(INK).text(clean(k), R - 240, y, { width: 150 }); doc.font("Helvetica-Bold").text(clean(v), R - 100, y, { width: 100, align: "right" }); y = doc.y + 6; };
  (qt.total_rows || []).forEach((r) => r && r.label && row(r.label, r.value || ""));
  if (vat) row("Total HT", money(qt.subtotal_cents));
  row("TVA", vat ? `${vat} % · ${money(qt.vat_cents)}` : "non applicable");
  doc.roundedRect(R - 240, y + 2, 240, 34, 8).fill("#05070C");
  doc.font("Helvetica").fontSize(10).fillColor("#FFFFFF").text(clean(qt.total_label || (vat ? "Total TTC" : "Total")), R - 226, y + 14);
  doc.font("Helvetica-Bold").fontSize(15).text(money(qt.total_cents), R - 130, y + 11, { width: 118, align: "right" });
  y += 52;
  if (qt.notes) { doc.font("Helvetica").fontSize(9.5).fillColor(MUT).text(clean(qt.notes), L, y, { width: CW }); y = doc.y + 10; }
  if (y > doc.page.height - 230) { doc.addPage(); y = 60; }
  doc.font("Helvetica-Bold").fontSize(15).fillColor(INK).text("Bon pour accord", L, y); y = doc.y + 6;
  if (b.quoteTerms) { doc.font("Helvetica").fontSize(9).fillColor(MUT).text(clean(b.quoteTerms), L, y, { width: CW }); y = doc.y + 10; }
  const bw = CW / 2 - 8;
  doc.roundedRect(L, y, bw, 130, 10).lineWidth(1.2).strokeColor(INK).stroke();
  doc.roundedRect(L + bw + 16, y, bw, 130, 10).stroke();
  doc.font("Helvetica-Bold").fontSize(10).fillColor(INK).text(`Pour ${clean(c.company || c.name || "le client")}`, L + 14, y + 12);
  const sig = img(qt.signature);
  if (qt.status === "signe" && sig) {
    try { doc.image(sig, L + 14, y + 32, { fit: [bw - 28, 56] }); } catch {}
    doc.font("Helvetica").fontSize(8.5).fillColor(MUT).text(`Signé électroniquement par ${clean(qt.signer_name)} le ${day(qt.signed_at)}`, L + 14, y + 96, { width: bw - 28 });
  } else doc.font("Helvetica").fontSize(9).fillColor(MUT).text("Date, signature, mention « Bon pour accord »", L + 14, y + 30, { width: bw - 28 });
  doc.font("Helvetica-Bold").fontSize(10).fillColor(INK).text(`Pour ${clean(b.company)}`, L + bw + 30, y + 12, { width: bw - 120 });
  doc.font("Helvetica").fontSize(9).fillColor(MUT).text(`${b.signerName ? clean(b.signerName) + "\n" : ""}Fait le ${day(qt.issue_date)}`, L + bw + 30, doc.y + 2, { width: bw - 120 });
  const own = img(b.ownerSignature); if (own) { try { doc.image(own, L + bw + 30, y + 70, { fit: [110, 44] }); } catch {} }
  const st = img(b.stamp); if (st) { try { doc.image(st, R - 112, y + 14, { fit: [100, 100] }); } catch {} }
  y += 142;
  if (qt.status === "signe" && qt.doc_hash) doc.font("Helvetica").fontSize(7.5).fillColor(MUT).text(clean(`Signature électronique : ${qt.signer_name}, le ${new Date(qt.signed_at).toLocaleString("fr-FR", { timeZone: "Europe/Paris" })}, IP ${qt.signer_ip || ""}. Empreinte SHA-256 : ${qt.doc_hash}`), L, y, { width: CW });
  const foot = clean([b.company, b.registration, b.email].filter(Boolean).join(" · "));
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i); doc.page.margins.bottom = 0;
    doc.font("Helvetica").fontSize(7.5).fillColor(MUT).text(`${foot}   ·   Page ${i + 1} / ${range.count}`, L, doc.page.height - 36, { width: CW, align: "center", lineBreak: false });
  }
  doc.end();
  return doc;
}

module.exports = { render };
