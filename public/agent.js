// Agent IA de prospection WhatsApp
const AG = { d: null, f: "all", timer: null };
const AG_STATE = {
  queued: ["En file", "mut"], active: ["En discussion", "ok"], handoff: ["À toi", "hot"], booked: ["RDV pris", "ok"],
  paused: ["En pause", "mut"], stopped: ["Arrêté", "mut"],
};
const agName = (l) => [l.first_name, l.last_name].filter(Boolean).join(" ") || l.name || l.phone;

function agOnView(v) {
  clearInterval(AG.timer);
  if (v !== "agent") return;
  loadAgent();
  AG.timer = setInterval(() => { if ($("#v-agent").classList.contains("on")) loadAgent(true); else clearInterval(AG.timer); }, 15000);
}

async function loadAgent(quiet) {
  try { AG.d = await api("/agent"); } catch (e) { if (!quiet) toast(e.message); return; }
  renderAgent();
}

function renderAgent() {
  const d = AG.d, c = d.config, n = d.counts || {};
  const tog = $("#ag-toggle");
  tog.textContent = c.enabled ? "Agent actif · Couper" : "Activer l'agent";
  tog.className = "btn " + (c.enabled ? "ag-on" : "primary");
  const hot = n.handoff || 0;
  const nb = $("#nav-agent"); if (nb) nb.textContent = hot ? hot : "";
  const warns = [];
  if (!d.whatsapp) warns.push(`WhatsApp n'est pas connecté : scanne le QR code dans <b>Conversations</b> pour que l'agent puisse écrire.`);
  if (!d.hasKey) warns.push(`La clé <b>ANTHROPIC_API_KEY</b> manque dans Railway : l'agent ne peut pas écrire.`);
  if (c.enabled && !d.inHours) warns.push(`Hors horaires d'envoi (${c.hourFrom} h–${c.hourTo} h, lundi–samedi) : les premiers messages partiront à la prochaine ouverture. Les réponses restent possibles de 8 h à 22 h.`);
  const kpi = (v, l, cls = "") => `<div class="ag-k ${cls}"><b>${v}</b><span>${l}</span></div>`;
  const tabs = [["all", "Tous"], ["active", "En discussion"], ["handoff", "À toi"], ["booked", "RDV pris"], ["queued", "En file"], ["off", "Pause / arrêt"]];
  const rows = d.leads.filter((l) => AG.f === "all" || (AG.f === "off" ? ["paused", "stopped"].includes(l.agent_state) : l.agent_state === AG.f));
  $("#ag-body").innerHTML = `
    ${warns.map((w) => `<div class="cv-chan wa mini warn"><div class="grow">${w}</div></div>`).join("")}
    <div class="ag-kpis">${kpi(d.sentToday + " / " + c.dailyCap, "1ers messages aujourd'hui")}${kpi(n.queued || 0, "En file d'attente")}${kpi(n.active || 0, "En discussion")}${kpi(hot, "À reprendre par toi", hot ? "hot" : "")}${kpi(n.booked || 0, "RDV réservés")}</div>
    <div class="ag-tabs" role="tablist">${tabs.map(([k, t]) => `<button data-f="${k}" class="${AG.f === k ? "on" : ""}">${t}</button>`).join("")}</div>
    <div class="ag-list">${rows.length ? rows.map(agRow).join("") : `<div class="cv-empty">${d.leads.length ? "Rien dans cette catégorie." : `Aucun prospect pour l'instant.<br><button class="btn primary" id="ag-add2">Ajouter des prospects</button>`}</div>`}</div>`;
  $$("#ag-body .ag-tabs button").forEach((b) => (b.onclick = () => { AG.f = b.dataset.f; renderAgent(); }));
  const a2 = $("#ag-add2"); if (a2) a2.onclick = agAdd;
  $$("#ag-body [data-ag]").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); agAct(Number(b.closest(".ag-row").dataset.id), b.dataset.ag); }));
  $$("#ag-body .ag-row").forEach((r) => (r.onclick = () => openConversation(Number(r.dataset.id), "whatsapp")));
}

function agRow(l) {
  const [lab, cls] = AG_STATE[l.agent_state] || [l.agent_state, "mut"];
  const when = l.last_at ? cvWhen(l.last_at) : "";
  const acts = {
    queued: [["paused", "Pause"], ["remove", "Retirer"]],
    active: [["paused", "Pause"], ["handoff", "Je prends la main"]],
    handoff: [["active", "Rendre à l'agent"], ["remove", "Retirer"]],
    booked: [["remove", "Retirer"]],
    paused: [["active", "Reprendre"], ["remove", "Retirer"]],
    stopped: [["queued", "Relancer"], ["remove", "Retirer"]],
  }[l.agent_state] || [];
  return `<div class="ag-row ${l.agent_state}" data-id="${l.id}">
    <span class="cv-av">${esc(cvInitials(l))}</span>
    <div class="ag-main"><div class="ag-top"><b>${esc(agName(l))}</b>${l.company && l.company !== agName(l) ? `<span class="muted"> · ${esc(l.company)}</span>` : ""}<span class="ag-badge ${cls}">${lab}</span><span class="ag-when">${when}</span></div>
      <div class="ag-last">${l.last_body ? esc(l.last_body).slice(0, 140) : '<span class="muted">Pas encore de message</span>'}</div>
      ${l.agent_note ? `<div class="ag-note">${esc(l.agent_note).slice(0, 260)}</div>` : ""}</div>
    <div class="ag-acts">${acts.map(([k, t]) => `<button class="btn quiet" data-ag="${k}">${t}</button>`).join("")}</div></div>`;
}

async function agAct(id, a) {
  try {
    if (a === "remove") { if (!(await confirmBox("Retirer ce prospect de l'agent ? L'historique de conversation reste.", "Retirer"))) return; }
    await api(`/agent/leads/${id}/state`, { method: "POST", body: JSON.stringify({ state: a }) });
    await loadAgent(true);
    if (a === "handoff") openConversation(id, "whatsapp");
  } catch (e) { toast(e.message); }
}

$("#ag-toggle").onclick = async () => {
  const d = AG.d; if (!d) return;
  const on = !d.config.enabled;
  if (on && !d.whatsapp) { toast("Connecte d'abord WhatsApp dans Conversations (QR code)"); return; }
  if (on && !(await confirmBox("Activer l'agent ? Il va écrire en premier aux prospects de la file, dans la limite de ton plafond quotidien, et répondre seul à leurs réponses.", "Activer"))) return;
  try { await api("/agent/config", { method: "PUT", body: JSON.stringify({ enabled: on }) }); toast(on ? "Agent activé" : "Agent coupé"); loadAgent(); } catch (e) { toast(e.message); }
};
$("#ag-add").onclick = () => agAdd();
$("#ag-conf").onclick = () => agConf();

async function agAdd() {
  let d; try { d = await api("/pipeline"); } catch (e) { return toast(e.message); }
  const taken = new Set((AG.d ? AG.d.leads : []).map((l) => l.id));
  const all = d.leads.filter((l) => l.phone && !taken.has(l.id) && l.stage !== "gagne" && l.status !== "pas_interesse");
  const stages = d.stages || [];
  const sel = new Set();
  bModal({
    title: "Ajouter des prospects à l'agent", sub: `${all.length} prospects avec un numéro, pas encore dans l'agent.`, go: "Ajouter à la file", width: 640,
    body: `<div class="ag-pick-h"><input id="agp-q" placeholder="Rechercher…" class="grow"><select id="agp-s"><option value="">Toutes les étapes</option>${stages.map((s) => `<option value="${esc(s.key || s.id)}">${esc(s.label || s.name || s.key)}</option>`).join("")}</select></div>
      <div class="ag-pick-t"><label><input type="checkbox" id="agp-all"> Tout sélectionner</label><span id="agp-n" class="muted"></span></div>
      <div id="agp-l" class="ag-pick"></div>
      <div class="ag-prev"><button class="btn quiet" id="agp-prev">Voir un exemple de 1er message</button><div id="agp-ex" class="small"></div></div>`,
    onGo: async () => {
      if (!sel.size) { toast("Choisis au moins un prospect"); return false; }
      const r = await api("/agent/enroll", { method: "POST", body: JSON.stringify({ ids: [...sel] }) });
      toast(`${r.added} prospect${r.added > 1 ? "s" : ""} ajouté${r.added > 1 ? "s" : ""} à la file`); AG.f = "queued"; loadAgent();
    },
  });
  const draw = () => {
    const t = $("#agp-q").value.trim().toLowerCase(), st = $("#agp-s").value;
    const rows = all.filter((l) => (!st || l.stage === st) && (!t || [agName(l), l.company, l.city, l.activity].join(" ").toLowerCase().includes(t))).slice(0, 300);
    $("#agp-l").innerHTML = rows.map((l) => `<label class="ag-p"><input type="checkbox" value="${l.id}" ${sel.has(l.id) ? "checked" : ""}><span><b>${esc(agName(l))}</b>${l.company && l.company !== agName(l) ? ` · ${esc(l.company)}` : ""}<small>${esc([l.activity, l.city, fmtPhone(l.phone)].filter(Boolean).join(" · "))}</small></span></label>`).join("") || `<div class="muted" style="padding:14px">Aucun prospect.</div>`;
    $$("#agp-l input").forEach((i) => (i.onchange = () => { i.checked ? sel.add(Number(i.value)) : sel.delete(Number(i.value)); $("#agp-n").textContent = sel.size + " sélectionné(s)"; }));
    $("#agp-all").onchange = (e) => { rows.forEach((l) => (e.target.checked ? sel.add(l.id) : sel.delete(l.id))); draw(); $("#agp-n").textContent = sel.size + " sélectionné(s)"; };
  };
  $("#agp-q").oninput = draw; $("#agp-s").onchange = draw; draw();
  $("#agp-prev").onclick = async () => {
    const id = [...sel][0] || (all[0] && all[0].id); if (!id) return;
    $("#agp-ex").textContent = "Rédaction…";
    try { $("#agp-ex").innerHTML = `<div class="ag-bub">${esc((await api("/agent/preview", { method: "POST", body: JSON.stringify({ leadId: id }) })).text).replace(/\n/g, "<br>")}</div>`; } catch (e) { $("#agp-ex").textContent = e.message; }
  };
}

function agConf() {
  const c = AG.d.config;
  bModal({
    title: "Réglages de l'agent", width: 720, go: "Enregistrer",
    body: `<label class="ag-f">Instructions de l'agent <small class="muted">(ce qu'il sait, son ton, ses règles : tu peux y coller ton propre prompt)</small><textarea id="agc-p" rows="14">${esc(c.prompt)}</textarea></label>
      <button class="btn quiet" id="agc-reset" type="button">Remettre les instructions Artizo par défaut</button>
      <div class="ag-grid">
        <label class="ag-f">1ers messages par jour<input type="number" id="agc-cap" min="1" max="100" value="${c.dailyCap}"></label>
        <label class="ag-f">Envoi à partir de (h)<input type="number" id="agc-from" min="0" max="23" value="${c.hourFrom}"></label>
        <label class="ag-f">Jusqu'à (h)<input type="number" id="agc-to" min="1" max="24" value="${c.hourTo}"></label>
        <label class="ag-f">Passe la main après (échanges)<input type="number" id="agc-turns" min="3" max="40" value="${c.maxTurns}"></label>
        <label class="ag-f">Calendrier de réservation<input id="agc-cal" value="${esc(c.calendar)}"></label>
        <label class="ag-f">Lien de réservation<input id="agc-url" value="${esc(c.bookingUrl)}"></label>
      </div>
      <p class="small muted">Plafond bas et horaires de bureau = numéro WhatsApp protégé. Envois espacés de 1 à 3 minutes, du lundi au samedi (heure de Paris).</p>`,
    onGo: async () => {
      await api("/agent/config", { method: "PUT", body: JSON.stringify({ prompt: $("#agc-p").value, dailyCap: $("#agc-cap").value, hourFrom: $("#agc-from").value, hourTo: $("#agc-to").value, maxTurns: $("#agc-turns").value, calendar: $("#agc-cal").value.trim(), bookingUrl: $("#agc-url").value.trim() }) });
      toast("Réglages enregistrés"); loadAgent();
    },
  });
  $("#agc-reset").onclick = async () => { if (!(await confirmBox("Remplacer les instructions par celles d'Artizo par défaut ?", "Remplacer"))) return; const r = await api("/agent/reset-prompt", { method: "POST" }); $("#agc-p").value = r.config.prompt; };
}
