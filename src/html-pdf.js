// HTML → PDF avec Chromium (même rendu que la page web). Si Chromium n'est pas disponible, on renvoie null
// et l'appelant utilise un PDF de secours.
const fs = require("fs");
const { execSync } = require("child_process");

let browserP = null;
function chromiumPath() {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  for (const bin of ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"]) {
    try { const p = execSync(`command -v ${bin}`, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); if (p) return p; } catch {}
  }
  return null;
}
async function browser() {
  if (browserP) {
    const b = await browserP.catch(() => null);
    if (b && b.connected) return b;
    browserP = null;
  }
  const exe = chromiumPath();
  if (!exe) return null;
  const puppeteer = require("puppeteer-core");
  browserP = puppeteer.launch({ executablePath: exe, headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--font-render-hinting=none"] });
  const b = await browserP;
  b.on("disconnected", () => { browserP = null; });
  return b;
}

const queue = [];
let busy = 0;
async function slot(fn) {
  if (busy >= 2) await new Promise((ok) => queue.push(ok));
  busy++;
  try { return await fn(); } finally { busy--; const n = queue.shift(); if (n) n(); }
}

async function render(html, { footerLeft = "", footerRight = "" } = {}) {
  let b;
  try { b = await browser(); } catch (e) { console.warn("Chromium indisponible :", e.message); return null; }
  if (!b) return null;
  return slot(async () => {
    const page = await b.newPage();
    try {
      await page.setContent(html, { waitUntil: "networkidle0", timeout: 20000 }).catch(() => {});
      await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
      const e = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
      return Buffer.from(await page.pdf({
        format: "A4", printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true,
        headerTemplate: "<span></span>",
        footerTemplate: `<div style="width:100%;margin:0 16mm;padding-top:6px;border-top:1px solid #E4E7EE;font-family:Inter,Arial,sans-serif;font-size:7.5px;color:#5B6475;display:flex;justify-content:space-between;-webkit-print-color-adjust:exact"><span>${e(footerLeft)}</span><span>${e(footerRight)}</span><span>Page <span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
        margin: { top: "0", bottom: "16mm", left: "0", right: "0" },
      }));
    } finally { await page.close().catch(() => {}); }
  });
}

module.exports = { render, available: () => !!chromiumPath() };
