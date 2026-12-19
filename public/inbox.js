/* Biznify — Conversations SMS et email */
const CV = { chan: "all", status: null, list: [], filter: "all", q: "", leadId: null, thread: null, channel: null, timer: null, drafts: {} };

const CV_ICON = {
  whatsapp: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/></svg>`,
  sms: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M10.5 18.5h3"/></svg>`,
  email: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 6.5 12 13l8.5-6.5"/></svg>`,
};
const CV_TEMPLATES = [
  ["Suite à notre appel", "Bonjour {prénom},\n\nMerci pour notre échange de tout à l'heure. Comme promis, voici un petit récapitulatif : notre IA répond à vos appels 24 h/24, qualifie vos clients et vous cale les rendez-vous directement dans votre agenda.\n\nOn se cale 15 minutes pour que je vous montre ?\n\n{ton prénom}"],
  ["Confirmation de RDV", "Bonjour {prénom}, c'est {ton prénom} de Biznify. Je vous confirme notre rendez-vous. À très vite !"],
  ["Relance", "Bonjour {prénom}, c'est {ton prénom} de Biznify. Je reviens vers vous suite à notre échange : avez-vous eu le temps d'y réfléchir ?"],
  ["Je n'ai pas pu vous joindre", "Bonjour {prénom}, {ton prénom} de Biznify. J'ai essayé de vous appeler, quand puis-je vous rappeler ?"],
];
const CH_LABEL = { sms: "SMS", email: "Email", whatsapp: "WhatsApp" };
const cvInitials = (l) => { const n = cvName(l).replace(/[^\p{L}\p{N} ]/gu, "").trim().split(/\s+/).filter(Boolean); return ((n[0] || "?")[0] + (n.length > 1 ? n[1][0] : "")).toUpperCase(); };
// WhatsApp : texte libre autorisé 24 h après le dernier message du prospect
const waWindow = (msgs) => { const last = [...msgs].reverse().find((m) => m.channel === "whatsapp" && m.direction === "in"); if (!last) return { open: false }; const left = 24 * 3600e3 - (Date.now() - new Date(last.created_at).getTime()); return { open: left > 0, left }; };
const waLeft = (ms) => { const h = Math.floor(ms / 3600e3), m = Math.floor((ms % 3600e3) / 60e3); return h ? `${h} h ${String(m).padStart(2, "0")}` : `${m} min`; };
const cvName = (l) => [l.first_name, l.last_name].filter(Boolean).join(" ") || l.name || l.company || l.phone || l.email || "Prospect";
const cvWhen = (iso) => {
  const d = new Date(iso), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "Hier";
  return d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
};
const cvFull = (iso) => new Date(iso).toLocaleString("fr-FR", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
// Un SMS fait 160 caractères (70 avec accents ou emojis hors alphabet GSM)
function smsParts(t) {
  const gsm = /^[\n\r @£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/.test(t);
  const len = t.length; if (!len) return { len, parts: 0, gsm };
  const one = gsm ? 160 : 70, many = gsm ? 153 : 67;
  return { len, gsm, parts: len <= one ? 1 : Math.ceil(len / many) };
}

async function cvStatus(refresh) {
  try { CV.status = await api("/inbox/status" + (refresh ? "?refresh=1" : "")); } catch { return; }
  $("#nav-unread").textContent = CV.status.unread || "";
}

function cvOnView(v) {
  clearInterval(CV.timer);
  if (v !== "conversations") return;
  loadConversations();
  CV.timer = setInterval(() => { if (document.visibilityState === "visible") loadConversations(true); }, 15000);
}

async function loadConversations(quiet) {
  await cvStatus();
  renderSetup();
  try {
    const r = await api(`/conversations?filter=${CV.filter}&channel=${CV.chan}&q=${encodeURIComponent(CV.q)}`);
    CV.list = r.conversations;
  } catch (e) { if (!quiet) toast(e.message); return; }
  renderList();
  if (CV.leadId) loadThread(CV.leadId, quiet);
  else if (!quiet) renderEmptyMain();
}

// la zone de conversation remplit l'écran sous l'en-tête
function cvFit() {
  const w = $("#v-conversations .cv-wrap"); if (!w || !$("#v-conversations").classList.contains("on")) return;
  w.style.height = Math.max(460, window.innerHeight - w.getBoundingClientRect().top - window.scrollY - 24) + "px";
}
window.addEventListener("resize", cvFit);

function renderSetup() {
  const s = CV.status; if (!s) return;
  const items = [];
  if (!s.email.ready) items.push(`<div class="cv-chan"><span class="cv-ic">${CV_ICON.email}</span><div class="grow"><b>Email</b><p>${esc(s.email.reason)}</p></div>${s.email.connected !== undefined && /Google/.test(s.email.reason) && !/Railway/.test(s.email.reason) ? `<a class="btn primary" href="/api/google/auth?ret=conversations">${s.email.connected ? "Autoriser Gmail" : "Connecter Google"}</a>` : ""}</div>`);
  if (s.wa && !s.wa.ready) items.push(`<div class="cv-chan wa"><span class="cv-ic">${CV_ICON.whatsapp}</span><div class="grow"><b>Branche ton WhatsApp</b><p>${esc(s.wa.reason || "WhatsApp indisponible")}</p>${s.wa.setup ? `<details class="cv-how"><summary>Comment faire (10 minutes)</summary><ol>
        <li>Dans <b>Twilio</b> : Messaging › Senders › <b>WhatsApp senders</b> › « Create new sender », avec ton numéro dédié à la prospection. Twilio te guide pour la vérification Meta de ton entreprise.</li>
        <li>Dans la configuration de ce sender, colle ce lien dans <b>« Incoming messages »</b> (méthode POST) : <code>${esc(s.wa.hook || "https://admin.biznify.pro/api/twilio/whatsapp")}</code></li>
        <li>Dans <b>Railway › Variables</b>, ajoute <code>TWILIO_WHATSAPP_FROM</code> avec ton numéro (ex. <code>+33612345678</code>).</li>
        <li>Pour écrire en premier : dans Twilio › <b>Content Template Builder</b>, crée un modèle texte « Bonjour {{1}}, c'est Yanis de Biznify… » et fais-le valider par Meta. Ajoute son identifiant dans Railway : <code>TWILIO_WHATSAPP_TEMPLATE_SID</code>.</li></ol></details>` : ""}</div><button class="btn ghost" id="cv-sms-retry">Revérifier</button></div>`);
  if (!s.sms.ready) items.push(`<div class="cv-chan"><span class="cv-ic">${CV_ICON.sms}</span><div class="grow"><b>SMS</b><p>${esc(s.sms.reason || "SMS indisponible")}</p></div><button class="btn ghost" id="cv-sms-retry">Revérifier</button></div>`);
  if (s.email.ready && s.email.receive && !s.email.receive.ready) items.push(`<div class="cv-chan"><span class="cv-ic">${CV_ICON.email}</span><div class="grow"><b>Réponses par email</b><p>${esc(s.email.receive.reason)}. Tes emails partent bien de ${esc(s.email.from)}.</p></div>${/Railway/.test(s.email.receive.reason) ? "" : `<a class="btn primary" href="/api/google/auth?ret=conversations">${s.email.connected ? "Autoriser Gmail" : "Connecter Google"}</a>`}</div>`);
  if (s.email.ready && s.email.error) items.push(`<div class="cv-chan"><span class="cv-ic">${CV_ICON.email}</span><div class="grow"><b>Réception des emails</b><p>${esc(s.email.error)}</p></div></div>`);
  $("#cv-setup").innerHTML = items.length ? `<div class="cv-setup">${items.join("")}</div>` : "";
  cvFit();
  const rb = $("#cv-sms-retry"); if (rb) rb.onclick = async () => { rb.disabled = true; await cvStatus(true); renderSetup(); if (CV.thread) renderComposer(); };
}

function renderList() {
  const el = $("#cv-list");
  if (!CV.list.length) {
    el.innerHTML = `<div class="cv-empty"><span class="cv-ic lg">${CV_ICON.whatsapp}</span>${CV.q || CV.filter === "unread" || CV.chan !== "all" ? "Aucune conversation ne correspond." : "Pas encore de conversation. Écris à un prospect avec « Nouveau message »."}</div>`;
    return;
  }
  el.innerHTML = CV.list.map((c) => `<button class="cv-item ${c.id === CV.leadId ? "on" : ""} ${c.unread ? "unread" : ""}" data-id="${c.id}">
      <span class="cv-av">${esc(cvInitials(c))}<i class="cv-chb ${c.last_channel}" title="${CH_LABEL[c.last_channel] || ""}">${CV_ICON[c.last_channel] || ""}</i></span>
      <span class="cv-i-body">
      <div class="cv-i-top"><b>${esc(cvName(c))}</b><span>${cvWhen(c.last_at)}</span></div>
      ${c.company && cvName(c) !== c.company ? `<div class="cv-i-co">${esc(c.company)}</div>` : ""}
      <div class="cv-i-last"><span class="txt">${c.last_direction === "out" ? "Toi : " : ""}${esc((c.last_channel === "email" && c.last_subject ? c.last_subject + " — " : "") + (c.last_body || "").replace(/\s+/g, " ")).slice(0, 140)}</span>${c.unread ? `<span class="cv-dot" aria-label="${c.unread} non lu${c.unread > 1 ? "s" : ""}">${c.unread}</span>` : ""}</div>
      </span>
    </button>`).join("");
  $$("#cv-list .cv-item").forEach((b) => (b.onclick = () => openConversation(Number(b.dataset.id))));
}

function renderEmptyMain() {
  $("#cv-main").innerHTML = `<div class="cv-none"><span class="cv-ic lg">${CV_ICON.whatsapp}</span><b>Tes conversations WhatsApp, SMS et emails au même endroit</b><p class="muted">Choisis une conversation à gauche, ou démarre-en une avec « Nouveau message ».</p></div>`;
}

async function openConversation(leadId, ch) {
  if (!$("#v-conversations").classList.contains("on")) { CV.leadId = leadId; CV.channel = ch || null; show("conversations"); return; }
  if (CV.leadId !== leadId) CV.channel = null;
  if (ch) CV.channel = ch;
  CV.leadId = leadId;
  $$("#cv-list .cv-item").forEach((b) => b.classList.toggle("on", Number(b.dataset.id) === leadId));
  $("#v-conversations").classList.add("cv-open");
  await loadThread(leadId);
}

async function loadThread(leadId, quiet) {
  let r;
  try { r = await api(`/conversations/${leadId}`); } catch (e) { if (!quiet) toast(e.message); return; }
  if (CV.leadId !== leadId) return;
  const sameCount = CV.thread && CV.thread.lead.id === leadId && CV.thread.messages.length === r.messages.length && CV.thread.messages.every((m, i) => m.status === r.messages[i].status);
  CV.thread = r;
  // la conversation ouverte est lue : on retire le badge
  const it = CV.list.find((c) => c.id === leadId); if (it && it.unread) { it.unread = 0; renderList(); cvStatus(); }
  if (quiet && sameCount) return;
  renderThread(!quiet || !sameCount);
}

function renderThread(scroll) {
  const { lead: l, messages } = CV.thread;
  if (!CV.channel) {
    const last = messages[messages.length - 1];
    CV.channel = last ? last.channel : l.phone ? (CV.status && CV.status.wa && CV.status.wa.ready ? "whatsapp" : "sms") : "email";
  }
  const draft = CV.drafts[l.id] || {};
  const keepText = $("#cv-text") ? $("#cv-text").value : null;
  const keepSubj = $("#cv-subj") ? $("#cv-subj").value : null;
  const sameLead = $("#cv-main").dataset.lead === String(l.id);
  let day = "";
  $("#cv-main").dataset.lead = l.id;
  $("#cv-main").innerHTML = `
    <header class="cv-head">
      <button class="btn quiet cv-back" aria-label="Retour aux conversations">‹</button>
      <div class="grow"><h2>${esc(cvName(l))}</h2><div class="small muted">${esc([l.company && cvName(l) !== l.company ? l.company : "", l.phone ? fmtPhone(l.phone) : "", l.email].filter(Boolean).join(" · ")) || "Pas de coordonnées"}</div></div>
      ${l.phone ? `<button class="btn ghost" id="cv-call">${ICON_PHONE.replace("<svg", '<svg width="15" height="15"')}<span class="cv-lbl">Appeler</span></button>` : ""}
      <button class="btn ghost" id="cv-lead" aria-label="Fiche prospect">${ICON_NOTE.replace("<svg", '<svg width="15" height="15"')}<span class="cv-lbl">Fiche prospect</span></button>
    </header>
    <div class="cv-msgs" id="cv-msgs">${messages.length ? messages.map((m) => {
      const d = new Date(m.created_at).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
      const sep = d !== day ? `<div class="cv-day">${esc(d)}</div>` : ""; day = d;
      const fail = m.status === "failed" || m.status === "undelivered";
      return `${sep}<div class="cv-msg ${m.direction} ${m.channel}">
        <div class="cv-bub">${m.channel === "email" && m.subject ? `<div class="cv-subj">${esc(m.subject)}</div>` : ""}${esc(m.body).replace(/\n/g, "<br>")}</div>
        <div class="cv-meta"><span class="cv-ic sm cvi-${m.channel}">${CV_ICON[m.channel]}</span>${CH_LABEL[m.channel] || "Email"} · <time title="${esc(cvFull(m.created_at))}">${new Date(m.created_at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}</time>${m.direction === "out" ? ` · ${fail ? `<span class="cv-fail">Non distribué${m.error ? " : " + esc(m.error) : ""}</span>` : m.status === "read" ? `<span class="cv-read">✓✓ Lu</span>` : m.status === "delivered" ? "✓✓ Distribué" : m.status === "sent" ? "✓ Envoyé" : m.status === "queued" || m.status === "accepted" || m.status === "sending" ? "En cours d'envoi" : esc(m.status || "")}` : ""}</div>
      </div>`;
    }).join("") : `<div class="cv-first">Aucun message avec ${esc(cvName(l))} pour l'instant. Écris le premier ci-dessous.</div>`}</div>
    <div class="cv-compose" id="cv-compose"></div>`;
  renderComposer();
  if (sameLead && keepText != null) { $("#cv-text").value = keepText; if ($("#cv-subj") && keepSubj != null) $("#cv-subj").value = keepSubj; updateCount(); }
  else if (draft.text) { $("#cv-text").value = draft.text; updateCount(); }
  const box = $("#cv-msgs"); if (scroll) box.scrollTop = box.scrollHeight;
  $(".cv-back").onclick = () => { $("#v-conversations").classList.remove("cv-open"); cvFit(); };
  cvFit();
  $("#cv-lead").onclick = () => openLead(l.id);
  const cb = $("#cv-call"); if (cb) cb.onclick = () => phoneCall(l);
}

function renderComposer() {
  if (!CV.thread) return;
  const l = CV.thread.lead, s = CV.status || { sms: {}, email: {}, wa: {} };
  s.wa = s.wa || {};
  const win = waWindow(CV.thread.messages);
  const tplMode = CV.channel === "whatsapp" && s.wa.ready && !win.open && s.wa.template;
  const can = {
    whatsapp: !l.phone ? "Ce prospect n'a pas de numéro" : !s.wa.ready ? (s.wa.reason || "WhatsApp indisponible") : (!win.open && !s.wa.template ? "Fenêtre de 24 h fermée : pour écrire en premier, WhatsApp impose un modèle approuvé par Meta. Ajoute-le dans Railway (TWILIO_WHATSAPP_TEMPLATE_SID)." : null),
    sms: !l.phone ? "Ce prospect n'a pas de numéro" : !s.sms.ready ? (s.sms.reason || "SMS indisponible") : null,
    email: !l.email ? "Ce prospect n'a pas d'email : ajoute-le sur sa fiche" : !s.email.ready ? (s.email.reason || "Email indisponible") : null,
  };
  const ch = CV.channel;
  const last = CV.thread.messages.filter((m) => m.channel === "email").pop();
  const prevText = $("#cv-text") ? $("#cv-text").value : "";
  $("#cv-compose").innerHTML = `
    <div class="cv-c-top">
      <div class="seg cv-chans" role="tablist" aria-label="Canal d'envoi">
        <button role="tab" data-ch="whatsapp" class="wa ${ch === "whatsapp" ? "on" : ""}" aria-selected="${ch === "whatsapp"}" title="${esc(can.whatsapp || "Envoyer par WhatsApp")}">${CV_ICON.whatsapp}WhatsApp</button>
        <button role="tab" data-ch="sms" class="${ch === "sms" ? "on" : ""}" aria-selected="${ch === "sms"}" title="${esc(can.sms || "Envoyer par SMS")}">${CV_ICON.sms}SMS</button>
        <button role="tab" data-ch="email" class="${ch === "email" ? "on" : ""}" aria-selected="${ch === "email"}" title="${esc(can.email || "Envoyer par email")}">${CV_ICON.email}Email</button>
      </div>
      <span class="small muted cv-to">${ch === "whatsapp" ? (l.phone ? "À " + esc(fmtPhone(l.phone)) : "") : ch === "sms" ? (l.phone ? "À " + esc(fmtPhone(l.phone)) : "") : l.email ? `À ${esc(l.email)}${s.email.from ? ` · depuis ${esc(s.email.from)}` : ""}` : ""}</span>
      <select id="cv-tpl" aria-label="Insérer un modèle"><option value="">Modèles</option>${CV_TEMPLATES.map(([n], i) => `<option value="${i}">${esc(n)}</option>`).join("")}</select>
    </div>
    ${can[ch] ? `<div class="cv-warn">${esc(can[ch])}</div>` : ""}
    ${ch === "whatsapp" && s.wa.ready ? (win.open ? `<div class="cv-win open">Conversation ouverte : écris librement pendant encore ${waLeft(win.left)}.</div>` : tplMode ? `<div class="cv-win closed">Premier message : il part avec ton modèle approuvé par Meta. Dès que ${esc(cvName(l))} répond, tu écris librement pendant 24 h.</div>` : "") : ""}
    ${ch === "email" ? `<input id="cv-subj" placeholder="Objet" aria-label="Objet" value="${esc(last && last.subject ? (/^re\s*:/i.test(last.subject) ? last.subject : "Re: " + last.subject) : "")}">` : ""}
    <div class="cv-c-row">
      <textarea id="cv-text" rows="3" placeholder="${ch === "sms" ? "Ton SMS…" : ch === "whatsapp" ? "Ton message WhatsApp…" : "Ton email…"}" aria-label="Message" ${tplMode ? "readonly" : ""}></textarea>
      <button class="btn ${ch === "whatsapp" ? "wa" : "primary"}" id="cv-send" ${can[ch] ? "disabled" : ""}>${tplMode ? "Envoyer le modèle" : "Envoyer"}</button>
    </div>
    <div class="cv-c-foot"><span id="cv-count" class="small muted"></span><span class="small muted">Ctrl + Entrée pour envoyer</span></div>`;
  $("#cv-text").value = prevText;
  if (tplMode) { const first = l.first_name || (l.name || "").split(" ")[0] || ""; $("#cv-text").value = s.wa.templateText ? s.wa.templateText.replace(/\{\{\s*1\s*\}\}/g, first).replace(/Bonjour ,/g, "Bonjour,") : "Ton modèle WhatsApp approuvé sera envoyé."; }
  $$(".cv-chans button").forEach((b) => (b.onclick = () => { CV.channel = b.dataset.ch; renderComposer(); $("#cv-text").focus(); }));
  $("#cv-text").oninput = () => { CV.drafts[l.id] = { text: $("#cv-text").value }; updateCount(); };
  $("#cv-text").onkeydown = (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } };
  $("#cv-tpl").onchange = (e) => {
    const t = CV_TEMPLATES[Number(e.target.value)]; e.target.value = ""; if (!t) return;
    const prenom = l.first_name || (l.name || "").split(" ")[0] || "";
    const me = (window.__me && window.__me.prenom) || (typeof settings !== "undefined" && settings && settings.prenom) || "Yanis";
    let txt = t[1].replace(/\{prénom\}/g, prenom).replace(/\{ton prénom\}/g, me).replace(/Bonjour ,/g, "Bonjour,").replace(/Bonjour  /g, "Bonjour ");
    if (CV.channel === "sms") txt = txt.replace(/\n\n/g, "\n");
    if (CV.channel === "whatsapp" && $("#cv-text").readOnly) return;
    $("#cv-text").value = txt; CV.drafts[l.id] = { text: txt }; updateCount(); $("#cv-text").focus();
    if (CV.channel === "email" && $("#cv-subj") && !$("#cv-subj").value) $("#cv-subj").value = t[0] === "Suite à notre appel" ? "Suite à notre appel" : t[0];
  };
  $("#cv-send").onclick = send;
  updateCount();
}

function updateCount() {
  const t = $("#cv-text"); if (!t) return;
  const v = t.value;
  if (CV.channel === "sms") {
    const p = smsParts(v);
    $("#cv-count").textContent = v ? `${p.len} caractère${p.len > 1 ? "s" : ""} · ${p.parts} SMS${!p.gsm ? " (accents ou emojis spéciaux : 70 caractères par SMS)" : ""}` : "";
  } else $("#cv-count").textContent = "";
}

async function send() {
  const b = $("#cv-send"); if (!b || b.disabled) return;
  const l = CV.thread.lead;
  const text = $("#cv-text").value.trim();
  if (!text) { toast("Écris un message"); return; }
  const tplSend = CV.channel === "whatsapp" && $("#cv-text").readOnly;
  b.disabled = true; b.innerHTML = `<span class="spin"></span>Envoi`;
  try {
    await api(`/conversations/${l.id}/send`, { method: "POST", body: JSON.stringify({ channel: CV.channel, body: text, subject: $("#cv-subj") ? $("#cv-subj").value : "" }) });
    $("#cv-text").value = ""; delete CV.drafts[l.id];
    toast(CV.channel === "sms" ? "SMS envoyé" : CV.channel === "whatsapp" ? (tplSend ? "Modèle WhatsApp envoyé" : "WhatsApp envoyé") : "Email envoyé");
    await loadThread(l.id);
    loadConversations(true);
  } catch (e) { toast(e.message); }
  if ($("#cv-send")) { $("#cv-send").disabled = false; $("#cv-send").textContent = $("#cv-text").readOnly ? "Envoyer le modèle" : "Envoyer"; }
}

/* ---------- Nouveau message ---------- */
$("#cv-new").onclick = async () => {
  const leads = (CRM.leads && CRM.leads.length ? CRM.leads : (await api("/pipeline").catch(() => ({ leads: [] }))).leads) || [];
  if (!CRM.leads.length) CRM.leads = leads;
  const label = (l) => `${cvName(l)}${l.company && cvName(l) !== l.company ? " — " + l.company : ""} #${l.id}`;
  bModal({
    title: "Nouveau message", sub: "Choisis le prospect à qui écrire.", go: "Ouvrir la conversation", width: 460,
    body: `<div class="field" style="margin-bottom:0"><label for="cv-pick">Prospect</label><input id="cv-pick" list="cv-picks" placeholder="Nom, entreprise ou numéro…"><datalist id="cv-picks">${leads.map((l) => `<option value="${esc(label(l))}"></option>`).join("")}</datalist></div>`,
    onGo: async () => {
      const m = $("#cv-pick").value.match(/#(\d+)\s*$/);
      if (!m) { toast("Choisis un prospect dans la liste"); return false; }
      openConversation(Number(m[1]));
    },
  });
};

$("#cv-q").oninput = (e) => { CV.q = e.target.value.trim(); clearTimeout(CV._qt); CV._qt = setTimeout(() => loadConversations(true), 250); };
$("#cv-chans").onclick = (e) => {
  const b = e.target.closest("button"); if (!b) return;
  CV.chan = b.dataset.c; $$("#cv-chans button").forEach((x) => x.classList.toggle("on", x === b)); loadConversations(true);
};
$("#cv-filter").onclick = (e) => {
  const b = e.target.closest("button"); if (!b) return;
  CV.filter = b.dataset.f; $$("#cv-filter button").forEach((x) => x.classList.toggle("on", x === b)); loadConversations(true);
};

// badge des messages non lus dans le menu
setTimeout(cvStatus, 1200);
setInterval(() => { if (document.visibilityState === "visible" && !$("#v-conversations").classList.contains("on")) cvStatus(); }, 60000);
