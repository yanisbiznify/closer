// Chat WhatsApp : bulles, photos, vidéos, vocaux, documents, QR code de connexion
const WA_EMOJIS = "😀 😁 😂 🤣 😊 😍 😘 😉 😎 🤗 🤔 😅 🙏 👍 👋 👏 🙌 💪 🔥 ✅ ⭐ 🎉 ❤️ 💯 📞 📅 📍 💼 🚀 😴 😢 😮".split(" ");
const WA_TICK = {
  sent: `<svg viewBox="0 0 16 11" width="15" height="11" aria-label="Envoyé"><path d="M11.07.65 4.9 7.36 2.5 5.1" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  delivered: `<svg viewBox="0 0 16 11" width="16" height="11" aria-label="Distribué"><path d="M11.07.65 4.9 7.36 2.5 5.1M14.6.65 8.4 7.36" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
};
const waKb = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + " Mo" : Math.max(1, Math.round(n / 1024)) + " Ko");
const waDur = (s) => { s = Math.round(Number(s) || 0); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
const waUrl = (id) => `/api/wa/media/${id}`;

function waTicks(m) {
  if (m.direction !== "out") return "";
  if (m.status === "failed" || m.status === "undelivered") return `<span class="wa-tick fail" title="${esc(m.error || "Non distribué")}">!</span>`;
  if (m.status === "read") return `<span class="wa-tick read" title="Lu">${WA_TICK.delivered}</span>`;
  if (m.status === "delivered") return `<span class="wa-tick" title="Distribué">${WA_TICK.delivered}</span>`;
  if (m.status === "queued" || m.status === "accepted" || m.status === "sending") return `<span class="wa-tick" title="En cours d'envoi">🕓</span>`;
  return `<span class="wa-tick" title="Envoyé">${WA_TICK.sent}</span>`;
}

function waMediaHtml(m) {
  if (!m.media_id) return "";
  const u = waUrl(m.media_id), t = m.media_type;
  if (t === "image") return `<img class="wa-img" src="${u}" loading="lazy" alt="Photo" data-full="${u}">`;
  if (t === "sticker") return `<img class="wa-sticker" src="${u}" loading="lazy" alt="Sticker">`;
  if (t === "video") return `<video class="wa-vid" src="${u}#t=0.1" controls preload="metadata" playsinline></video>`;
  if (t === "voice" || t === "audio") return `<div class="wa-voice" data-src="${u}" data-secs="${Number(m.media_secs) || 0}">
      <button class="wa-play" aria-label="Lire">▶</button>
      <div class="wa-track"><i class="wa-bars"></i><b class="wa-fill"><i class="wa-bars on"></i></b></div>
      <span class="wa-dur">${waDur(m.media_secs)}</span></div>
    <div class="wa-tr" data-mid="${m.id}">${m.media_text ? `<span>${esc(m.media_text)}</span>` : `<button type="button" class="wa-tr-btn">📝 Lire le texte</button>`}</div>`;
  return `<a class="wa-doc" href="${u}?dl=1" download="${esc(m.media_name || "fichier")}"><span class="wa-doc-ic">📄</span><span class="wa-doc-n"><b>${esc(m.media_name || "Document")}</b><small>${esc((m.media_mime || "").split("/").pop().toUpperCase())}</small></span><span class="wa-doc-dl">⬇</span></a>`;
}

function waMsgHtml(m) {
  const time = new Date(m.created_at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  const media = waMediaHtml(m);
  const only = media && !m.body && (m.media_type === "image" || m.media_type === "video") ? " only-media" : "";
  return `<div class="cv-msg ${m.direction} whatsapp"><div class="cv-bub wa-bub${only}">${m.by_agent ? `<span class="wa-bot" title="Message écrit par l'agent IA">🤖 Agent IA</span>` : ""}${media}${m.body ? `<div class="wa-text">${esc(m.body).replace(/\n/g, "<br>")}</div>` : ""}<span class="wa-meta"><time title="${esc(cvFull(m.created_at))}">${time}</time>${waTicks(m)}</span></div></div>`;
}

/* ---------- Après affichage : lecteurs vocaux, photos plein écran ---------- */
let WA_AUDIO = null;
function waAfterRender() {
  const box = $("#cv-msgs"); if (!box) return;
  $$(".wa-voice", box).forEach((v) => {
    const bars = v.querySelector(".wa-bars");
    // petite « forme d'onde » stable, dérivée de l'adresse du fichier
    let h = 0; for (const ch of v.dataset.src) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const mk = () => Array.from({ length: 28 }, () => { h = (h * 1103515245 + 12345) >>> 0; return `<s style="height:${25 + (h % 70)}%"></s>`; }).join("");
    const html = mk(); bars.innerHTML = html; const on = v.querySelector(".wa-bars.on"); if (on) { on.innerHTML = html; on.style.width = v.querySelector(".wa-track").clientWidth + "px"; }
  });
  box.onclick = (e) => {
    const img = e.target.closest(".wa-img"); if (img) return waLightbox(img.dataset.full);
    const tb = e.target.closest(".wa-tr-btn"); if (tb) return waTranscribe(tb);
    const pl = e.target.closest(".wa-play"); if (pl) return waToggle(pl.closest(".wa-voice"));
    const tr = e.target.closest(".wa-track"); if (tr && WA_AUDIO && WA_AUDIO.v === tr.closest(".wa-voice")) { const r = tr.getBoundingClientRect(); const d = WA_AUDIO.a.duration; if (isFinite(d)) WA_AUDIO.a.currentTime = d * Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); }
  };
}
async function waTranscribe(btn) {
  const box = btn.closest(".wa-tr"); btn.disabled = true; btn.textContent = "Transcription…";
  try { const r = await api(`/wa/transcribe/${box.dataset.mid}`, { method: "POST" }); box.innerHTML = `<span>${esc(r.text)}</span>`; }
  catch (e) { toast(e.message); btn.disabled = false; btn.textContent = "📝 Lire le texte"; }
}
function waToggle(v) {
  if (WA_AUDIO && WA_AUDIO.v === v) { WA_AUDIO.a.paused ? WA_AUDIO.a.play() : WA_AUDIO.a.pause(); return; }
  if (WA_AUDIO) { WA_AUDIO.a.pause(); waVoiceReset(WA_AUDIO.v); }
  const a = new Audio(v.dataset.src); WA_AUDIO = { a, v };
  const btn = v.querySelector(".wa-play"), fill = v.querySelector(".wa-fill"), dur = v.querySelector(".wa-dur");
  a.onplay = () => { btn.textContent = "⏸"; v.classList.add("playing"); };
  a.onpause = () => { btn.textContent = "▶"; v.classList.remove("playing"); };
  a.ontimeupdate = () => { const d = a.duration || Number(v.dataset.secs) || 0; if (d) fill.style.width = (a.currentTime / d) * 100 + "%"; dur.textContent = waDur(a.currentTime); };
  a.onended = () => waVoiceReset(v);
  a.onerror = () => { toast("Impossible de lire ce vocal dans ce navigateur"); waVoiceReset(v); };
  a.play().catch(() => {});
}
function waVoiceReset(v) {
  const btn = v.querySelector(".wa-play"), fill = v.querySelector(".wa-fill"), dur = v.querySelector(".wa-dur");
  btn.textContent = "▶"; v.classList.remove("playing"); fill.style.width = "0"; dur.textContent = waDur(v.dataset.secs);
}
function waLightbox(src) {
  const o = document.createElement("div"); o.className = "wa-lb";
  o.innerHTML = `<button aria-label="Fermer">✕</button><a class="wa-lb-dl" href="${src}?dl=1" download>⬇ Télécharger</a><img src="${src}" alt="">`;
  const close = () => { o.remove(); document.removeEventListener("keydown", esc2); };
  const esc2 = (e) => { if (e.key === "Escape") close(); };
  o.onclick = (e) => { if (e.target === o || e.target.tagName === "BUTTON") close(); };
  document.addEventListener("keydown", esc2); document.body.appendChild(o);
}

/* ---------- Zone d'écriture façon WhatsApp ---------- */
const WA_IC = {
  smile: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/></svg>`,
  clip: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m21 11.5-8.5 8.5a5.5 5.5 0 0 1-7.8-7.8l9-9a3.7 3.7 0 0 1 5.2 5.2l-9 9a1.8 1.8 0 0 1-2.6-2.6l8.3-8.3"/></svg>`,
  mic: `<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M12 15.5a3.5 3.5 0 0 0 3.5-3.5V6a3.5 3.5 0 0 0-7 0v6a3.5 3.5 0 0 0 3.5 3.5Zm6-3.5a6 6 0 0 1-12 0H4.5a7.5 7.5 0 0 0 6.75 7.46V22h1.5v-2.54A7.5 7.5 0 0 0 19.5 12H18Z"/></svg>`,
  send: `<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M3.4 20.4 21 12 3.4 3.6l-.01 6.5L15 12 3.39 13.9z"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>`,
  photo: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.8"/><path d="m21 16-5-5-9 9"/></svg>`,
  doc: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>`,
};
let WA_REC = null;

function waComposer() {
  const row = $(".cv-c-row"), foot = $(".cv-c-foot"), top = $(".cv-c-top");
  if (!row) return;
  const ta = $("#cv-text");
  foot.remove();
  row.className = "wa-row";
  row.innerHTML = `
    <div class="wa-pill">
      <button class="wa-ib" id="wa-emoji" type="button" aria-label="Emojis">${WA_IC.smile}</button>
      <button class="wa-ib" id="wa-attach" type="button" aria-label="Joindre un fichier">${WA_IC.clip}</button>
    </div>`;
  const pill = row.querySelector(".wa-pill");
  ta.rows = 1; ta.placeholder = "Écris un message";
  pill.appendChild(ta);
  const send = document.createElement("button");
  send.id = "cv-send"; send.type = "button"; send.className = "wa-round"; send.setAttribute("aria-label", "Envoyer");
  row.appendChild(send);
  const sync = () => {
    const has = !!ta.value.trim();
    send.innerHTML = has ? WA_IC.send : WA_IC.mic; send.dataset.mode = has ? "send" : "mic";
    send.setAttribute("aria-label", has ? "Envoyer" : "Enregistrer un vocal");
    ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 140) + "px";
  };
  ta.addEventListener("input", sync);
  ta.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (ta.value.trim()) send.click(); } };
  ta.addEventListener("paste", (e) => { const f = [...(e.clipboardData ? e.clipboardData.files : [])][0]; if (f) { e.preventDefault(); waPreview(f); } });
  send.onclick = () => { if (send.dataset.mode === "send") window.send(); else waRecord(); };
  sync();
  // emojis
  $("#wa-emoji").onclick = (e) => {
    e.stopPropagation(); const old = $(".wa-pop"); if (old) { old.remove(); return; }
    const p = document.createElement("div"); p.className = "wa-pop wa-emo";
    p.innerHTML = WA_EMOJIS.map((x) => `<button type="button">${x}</button>`).join("");
    p.onclick = (ev) => { const b = ev.target.closest("button"); if (!b) return; const s0 = ta.selectionStart || ta.value.length; ta.value = ta.value.slice(0, s0) + b.textContent + ta.value.slice(ta.selectionEnd || s0); ta.dispatchEvent(new Event("input")); ta.focus(); };
    $("#cv-compose").appendChild(p);
    setTimeout(() => document.addEventListener("click", function h(ev) { if (!p.contains(ev.target)) { p.remove(); document.removeEventListener("click", h); } }), 0);
  };
  // pièces jointes
  $("#wa-attach").onclick = (e) => {
    e.stopPropagation(); const old = $(".wa-pop"); if (old) { old.remove(); return; }
    const p = document.createElement("div"); p.className = "wa-pop wa-menu";
    p.innerHTML = `<button type="button" data-k="media"><span class="wa-mi ph">${WA_IC.photo}</span>Photo ou vidéo</button><button type="button" data-k="doc"><span class="wa-mi dc">${WA_IC.doc}</span>Document</button>`;
    p.onclick = (ev) => {
      const b = ev.target.closest("button"); if (!b) return; p.remove();
      const inp = document.createElement("input"); inp.type = "file"; inp.multiple = false;
      inp.accept = b.dataset.k === "media" ? "image/*,video/*" : "*/*";
      inp.onchange = () => { if (inp.files[0]) waPreview(inp.files[0]); };
      inp.click();
    };
    $("#cv-compose").appendChild(p);
    setTimeout(() => document.addEventListener("click", function h(ev) { if (!p.contains(ev.target)) { p.remove(); document.removeEventListener("click", h); } }), 0);
  };
  // glisser-déposer sur la conversation
  const main = $("#cv-main");
  main.ondragover = (e) => { if (CV.channel === "whatsapp" && e.dataTransfer && [...e.dataTransfer.types].includes("Files")) { e.preventDefault(); main.classList.add("wa-drop"); } };
  main.ondragleave = (e) => { if (e.target === main) main.classList.remove("wa-drop"); };
  main.ondrop = (e) => { main.classList.remove("wa-drop"); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f && CV.channel === "whatsapp") { e.preventDefault(); waPreview(f); } };
}

const waKind = (f) => (/^image\//.test(f.type) && !/svg/.test(f.type) ? "image" : /^video\//.test(f.type) ? "video" : /^audio\//.test(f.type) ? "audio" : "document");

async function waUpload(leadId, blob, { kind, name, caption, secs }) {
  return api(`/conversations/${leadId}/send-media`, {
    method: "POST", body: blob,
    headers: { "Content-Type": blob.type || "application/octet-stream", "x-kind": kind, "x-name": encodeURIComponent(name || ""), "x-caption": encodeURIComponent(caption || ""), "x-secs": String(secs || 0) },
  });
}

function waPreview(file) {
  if (file.size > 40 * 1024 * 1024) { toast("Fichier trop lourd (40 Mo max)"); return; }
  const l = CV.thread.lead, kind = waKind(file), url = URL.createObjectURL(file);
  const o = document.createElement("div"); o.className = "wa-lb wa-prev";
  const view = kind === "image" ? `<img src="${url}" alt="">` : kind === "video" ? `<video src="${url}" controls playsinline></video>` : `<div class="wa-prev-doc"><span>📄</span><b>${esc(file.name)}</b><small>${waKb(file.size)}</small></div>`;
  o.innerHTML = `<button class="wa-x" aria-label="Annuler">✕</button><div class="wa-prev-in">${view}</div>
    <div class="wa-prev-bar"><input id="wa-cap" placeholder="Ajouter une légende…" maxlength="900"><button class="wa-round" id="wa-go" aria-label="Envoyer">${WA_IC.send}</button></div>`;
  const close = () => { URL.revokeObjectURL(url); o.remove(); };
  o.querySelector(".wa-x").onclick = close;
  const go = async () => {
    const b = $("#wa-go"); b.disabled = true; b.innerHTML = `<span class="spin"></span>`;
    try {
      await waUpload(l.id, file, { kind, name: file.name, caption: $("#wa-cap").value.trim() });
      close(); toast("Envoyé sur WhatsApp"); await loadThread(l.id); loadConversations(true);
    } catch (e) { toast(e.message); b.disabled = false; b.innerHTML = WA_IC.send; }
  };
  o.querySelector("#wa-go").onclick = go;
  o.querySelector("#wa-cap").onkeydown = (e) => { if (e.key === "Enter") go(); if (e.key === "Escape") close(); };
  document.body.appendChild(o); o.querySelector("#wa-cap").focus();
}

/* ---------- Vocaux ---------- */
async function waRecord() {
  if (WA_REC) return;
  if (!navigator.mediaDevices || !window.MediaRecorder) { toast("Ton navigateur ne peut pas enregistrer de vocal"); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { toast("Autorise le micro dans ton navigateur pour envoyer un vocal"); return; }
  const mime = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((m) => MediaRecorder.isTypeSupported(m)) || "";
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : {});
  const chunks = []; let t0 = Date.now(), cancelled = false, timer = null;
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const row = $(".wa-row");
  const saved = row.innerHTML;
  row.innerHTML = `<div class="wa-rec"><button class="wa-ib" id="wa-rc-x" aria-label="Annuler">${WA_IC.trash}</button><span class="wa-dot"></span><b id="wa-rc-t">0:00</b><span class="wa-rec-h">Enregistrement…</span></div><button class="wa-round" id="wa-rc-ok" aria-label="Envoyer le vocal">${WA_IC.send}</button>`;
  const stop = () => { clearInterval(timer); stream.getTracks().forEach((t) => t.stop()); WA_REC = null; };
  rec.onstop = async () => {
    stop();
    const secs = Math.max(1, Math.round((Date.now() - t0) / 1000));
    if (cancelled) { renderComposer(); return; }
    const blob = new Blob(chunks, { type: rec.mimeType || mime || "audio/webm" });
    const ok = $("#wa-rc-ok"); if (ok) { ok.disabled = true; ok.innerHTML = `<span class="spin"></span>`; }
    try { await waUpload(CV.thread.lead.id, blob, { kind: "voice", name: "vocal", secs }); toast("Vocal envoyé"); await loadThread(CV.thread.lead.id); loadConversations(true); }
    catch (e) { toast(e.message); }
    renderComposer();
  };
  WA_REC = rec; rec.start();
  timer = setInterval(() => { const s = Math.round((Date.now() - t0) / 1000); const el = $("#wa-rc-t"); if (el) el.textContent = waDur(s); if (s >= 300) rec.stop(); }, 250);
  $("#wa-rc-x").onclick = () => { cancelled = true; rec.stop(); };
  $("#wa-rc-ok").onclick = () => { if (Date.now() - t0 < 700) { cancelled = true; } rec.stop(); };
}

/* ---------- Connexion par QR code ---------- */
function waSetupItem(s) {
  const w = s.wa; if (!w) return "";
  if (w.ready && w.via === "qr") return `<div class="cv-chan wa ok mini"><span class="cv-ic">${CV_ICON.whatsapp}</span><div class="grow"><b>WhatsApp connecté</b> <span class="small muted">${esc(w.number ? fmtPhone(w.number) : "Ton WhatsApp Business")}</span></div><button class="btn quiet" id="wa-off">Déconnecter</button></div>`;
  if (w.ready) return "";
  if (w.via !== "qr") return "";
  return `<div class="cv-chan wa"><span class="cv-ic">${CV_ICON.whatsapp}</span><div class="grow"><b>Connecte ton WhatsApp Business</b><p>${esc(w.error || w.reason || "Scanne un QR code avec ton téléphone, comme WhatsApp Web.")}</p></div><button class="btn wa" id="wa-on">Scanner le QR code</button></div>`;
}
function waBindSetup() {
  const on = $("#wa-on"); if (on) on.onclick = waQr;
  const off = $("#wa-off"); if (off) off.onclick = async () => {
    if (!(await confirmBox("Déconnecter WhatsApp ? Tu ne recevras plus tes messages WhatsApp dans l'app. Tu pourras te reconnecter avec un QR code.", "Déconnecter"))) return;
    try { await api("/wa/logout", { method: "POST" }); await cvStatus(true); renderSetup(); if (CV.thread) renderComposer(); toast("WhatsApp déconnecté"); } catch (e) { toast(e.message); }
  };
}
async function waQr() {
  const o = document.createElement("div"); o.className = "wa-lb wa-qr";
  o.innerHTML = `<div class="wa-qr-card"><button class="wa-x" aria-label="Fermer">✕</button>
    <h3>Connecte ton WhatsApp Business</h3>
    <ol><li>Ouvre <b>WhatsApp Business</b> sur ton téléphone</li><li>Appuie sur <b>⋮ / Réglages › Appareils connectés</b></li><li>Appuie sur <b>Connecter un appareil</b> et scanne ce code</li></ol>
    <div class="wa-qr-box" id="wa-qr-box"><span class="spin"></span></div>
    <p class="small muted" id="wa-qr-st">Préparation du code…</p>
    <p class="small muted">Utilise surtout WhatsApp pour répondre et relancer des prospects qui te connaissent : trop de messages à froid peuvent faire bloquer ton numéro.</p></div>`;
  let alive = true;
  const close = () => { alive = false; o.remove(); };
  o.onclick = (e) => { if (e.target === o || e.target.classList.contains("wa-x")) close(); };
  document.body.appendChild(o);
  try { await api("/wa/connect", { method: "POST" }); } catch (e) { toast(e.message); close(); return; }
  while (alive) {
    let st; try { st = await api("/wa/status"); } catch { st = null; }
    if (!alive) break;
    if (st && st.state === "open") { close(); toast("WhatsApp connecté ✓"); await cvStatus(true); renderSetup(); if (CV.thread) renderComposer(); loadConversations(true); break; }
    const box = $("#wa-qr-box");
    if (st && st.qr && box) { box.innerHTML = `<img src="${st.qr}" alt="QR code WhatsApp">`; $("#wa-qr-st").textContent = "En attente du scan…"; }
    else if (st && st.error && $("#wa-qr-st")) $("#wa-qr-st").textContent = st.error;
    await new Promise((r) => setTimeout(r, 2000));
  }
}
