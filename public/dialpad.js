/* Clavier flottant : composer un numéro et appeler depuis le Pipeline */
(() => {
  const KEYS = [["1", ""], ["2", "ABC"], ["3", "DEF"], ["4", "GHI"], ["5", "JKL"], ["6", "MNO"], ["7", "PQRS"], ["8", "TUV"], ["9", "WXYZ"], ["*", ""], ["0", "+"], ["#", ""]];
  const ICON_PAD = '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><circle cx="6" cy="5" r="1.9"/><circle cx="12" cy="5" r="1.9"/><circle cx="18" cy="5" r="1.9"/><circle cx="6" cy="11" r="1.9"/><circle cx="12" cy="11" r="1.9"/><circle cx="18" cy="11" r="1.9"/><circle cx="6" cy="17" r="1.9"/><circle cx="12" cy="17" r="1.9"/><circle cx="18" cy="17" r="1.9"/><circle cx="12" cy="22" r="1.6"/></svg>';
  const ICON_CALL = '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.18 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.1 9.9a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.9.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';
  const ICON_DEL = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z"/><path d="m18 9-6 6M12 9l6 6"/></svg>';
  const DP = { num: "", lead: null, t: null, open: false };

  // numéro français tapé en 06… → +336…
  const toE164 = (s) => {
    let d = String(s || "").replace(/[^\d+]/g, "");
    if (d.startsWith("00")) d = "+" + d.slice(2);
    if (/^0\d{9}$/.test(d)) d = "+33" + d.slice(1);
    return d;
  };
  const pretty = (s) => {
    const d = String(s || "");
    if (/^0\d{0,9}$/.test(d)) return d.replace(/(\d{2})(?=\d)/g, "$1 ").trim();
    if (/^\+33\d{0,9}$/.test(d)) return ("+33 " + d.slice(3).replace(/^(\d)(\d*)/, "$1 $2").replace(/(\d{2})(?=\d)/g, "$1 ")).replace(/\s+/g, " ").trim();
    return d;
  };
  const valid = (s) => /^\+\d{8,15}$/.test(toE164(s));
  const who = (l) => l.company || [l.first_name, l.last_name].filter(Boolean).join(" ") || l.name || "";

  function mount() {
    if ($("#dp-fab")) return;
    const fab = document.createElement("button");
    fab.id = "dp-fab"; fab.className = "dp-fab"; fab.type = "button";
    fab.setAttribute("aria-label", "Composer un numéro"); fab.title = "Composer un numéro";
    fab.innerHTML = ICON_PAD;
    fab.onclick = () => (DP.open ? close() : open());
    document.body.appendChild(fab);
    const box = document.createElement("div");
    box.id = "dp"; box.className = "dp"; box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Clavier");
    document.body.appendChild(box);
    document.addEventListener("keydown", (e) => {
      if (!DP.open) return;
      if (e.key === "Escape") { close(); return; }
      if (document.activeElement && document.activeElement.id === "dp-in") return;
      if (/^[0-9*#+]$/.test(e.key)) { press(e.key); e.preventDefault(); }
      else if (e.key === "Backspace") { del(); e.preventDefault(); }
      else if (e.key === "Enter") { call(); e.preventDefault(); }
    });
  }
  function sync() {
    const on = $("#v-pipeline") && $("#v-pipeline").classList.contains("on") && !(window.__views && !window.__views.includes("dialer"));
    document.body.classList.toggle("dp-here", !!on);
    if (!on && DP.open) close();
  }
  function render() {
    const box = $("#dp");
    box.innerHTML = `
      <div class="dp-h"><b>Composer un numéro</b><button class="btn quiet ph-ic" id="dp-x" aria-label="Fermer">✕</button></div>
      <input id="dp-in" class="dp-in" type="tel" inputmode="tel" autocomplete="off" placeholder="06 12 34 56 78" value="${esc(pretty(DP.num))}" aria-label="Numéro à appeler">
      <div class="dp-who" id="dp-who" aria-live="polite">${DP.lead ? `<span class="dp-tag">Prospect</span> ${esc(who(DP.lead))}` : DP.num && valid(DP.num) ? "Numéro inconnu" : "&nbsp;"}</div>
      <div class="dp-keys">${KEYS.map(([k, s]) => `<button type="button" data-k="${k}"><b>${k}</b><small>${s || "&nbsp;"}</small></button>`).join("")}</div>
      <div class="dp-foot"><span></span><button type="button" class="dp-call" id="dp-call" ${valid(DP.num) ? "" : "disabled"} aria-label="Appeler">${ICON_CALL}</button><button type="button" class="dp-del" id="dp-del" aria-label="Effacer" ${DP.num ? "" : "hidden"}>${ICON_DEL}</button></div>`;
    $("#dp-x").onclick = close;
    $("#dp-call").onclick = call;
    const d = $("#dp-del");
    d.onclick = del;
    let hold; d.onpointerdown = () => { hold = setTimeout(() => { DP.num = ""; DP.lead = null; render(); }, 600); };
    d.onpointerup = d.onpointerleave = () => clearTimeout(hold);
    $$("#dp [data-k]").forEach((b) => {
      let t;
      b.onpointerdown = () => { if (b.dataset.k === "0") t = setTimeout(() => { t = "plus"; press("+"); }, 550); };
      b.onclick = () => { if (t === "plus") { t = null; return; } clearTimeout(t); press(b.dataset.k); };
    });
    const inp = $("#dp-in");
    inp.oninput = () => { DP.num = inp.value.replace(/[^\d+*#]/g, ""); refresh(false); };
    inp.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); call(); } };
  }
  function refresh(full = true) {
    if (full) { const i = $("#dp-in"); if (i) i.value = pretty(DP.num); }
    const c = $("#dp-call"); if (c) c.disabled = !valid(DP.num);
    const d = $("#dp-del"); if (d) d.hidden = !DP.num;
    DP.lead = null; showWho();
    clearTimeout(DP.t);
    if (valid(DP.num)) DP.t = setTimeout(async () => {
      const n = DP.num;
      try { const r = await api(`/incoming/lookup?phone=${encodeURIComponent(toE164(n))}`); if (n === DP.num) { DP.lead = r.lead; showWho(); } } catch {}
    }, 300);
  }
  function showWho() {
    const w = $("#dp-who"); if (!w) return;
    w.innerHTML = DP.lead ? `<span class="dp-tag">Prospect</span> ${esc(who(DP.lead))}` : DP.num && valid(DP.num) ? "Numéro inconnu" : "&nbsp;";
  }
  function press(k) {
    if (DP.num.length >= 16) return;
    if (k === "+" && DP.num) return;
    DP.num += k;
    try { navigator.vibrate && navigator.vibrate(6); } catch {}
    refresh();
  }
  function del() { DP.num = DP.num.slice(0, -1); refresh(); }
  async function call() {
    if (!valid(DP.num)) { toast("Numéro incomplet"); return; }
    const phone = toE164(DP.num);
    const lead = DP.lead ? { ...DP.lead, phone } : { id: null, phone, name: "" };
    if (typeof phoneBusy === "function" && phoneBusy()) { toast("Termine d'abord l'appel en cours"); return; }
    close();
    const ok = await phoneCall(lead, { onDone: () => { if (typeof loadPipeline === "function") loadPipeline(); } });
    if (ok !== false) { DP.num = ""; DP.lead = null; }
  }
  function open() {
    DP.open = true; render();
    $("#dp").classList.add("on"); $("#dp-fab").classList.add("on");
    const fine = window.matchMedia("(pointer: fine)").matches;
    if (fine) setTimeout(() => { const i = $("#dp-in"); i && i.focus(); }, 50);
  }
  function close() {
    DP.open = false;
    const b = $("#dp"); if (b) b.classList.remove("on");
    const f = $("#dp-fab"); if (f) f.classList.remove("on");
  }

  window.addEventListener("load", () => {
    mount(); sync();
    const _show = window.show;
    window.show = function () { const r = _show.apply(this, arguments); sync(); return r; };
    setTimeout(sync, 1500);
  });
  window.openDialpad = (num) => { if (num) DP.num = String(num); open(); if (num) refresh(); };
})();
