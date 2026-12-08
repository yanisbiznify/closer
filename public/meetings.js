/* Réunions : enregistrer une visio Google Meet (onglet + micro), compte rendu automatique */
(() => {
  const MT = { list: [], leads: null, phase: "idle", rec: null, seq: 0, queue: Promise.resolve(), t0: 0, acc: 0, timer: null, meeting: null, upErr: null, poll: null, raf: null };
  const canRecord = () => !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia && window.MediaRecorder && window.AudioContext);
  const clock = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0"); };
  const STATUS = { recording: "Enregistrement…", queued: "En attente", transcribing: "Transcription…", summarizing: "Compte rendu…", done: "Prêt", error: "Erreur" };
  const busyStatus = (s) => ["queued", "transcribing", "summarizing"].includes(s);

  async function loadLeads() {
    if (MT.leads) return MT.leads;
    try { MT.leads = (await api("/meetings/leads")).leads; } catch { MT.leads = []; }
    return MT.leads;
  }
  const leadId = (v) => { const l = (MT.leads || []).find((x) => x.name === String(v || "").trim()); return l ? l.id : null; };

  /* ---------- Liste ---------- */
  async function loadMeetings() {
    try { const r = await api("/meetings"); MT.list = r.meetings; MT.ready = r.ready; } catch (e) { $("#mt-list").innerHTML = `<li class="muted small" style="padding:16px">${esc(e.message)}</li>`; return; }
    renderList();
    clearTimeout(MT.poll);
    if (MT.list.some((m) => busyStatus(m.status)) && $("#v-meetings").classList.contains("on")) MT.poll = setTimeout(loadMeetings, 5000);
  }
  function renderList() {
    $("#mt-count").textContent = MT.list.length ? `${MT.list.length} réunion${MT.list.length > 1 ? "s" : ""}` : "";
    if (!MT.list.length) { $("#mt-list").innerHTML = `<li class="mt-empty"><b>Aucune réunion pour l'instant</b><span>Lance ta première visio Meet, enregistre-la ici, et le compte rendu arrive quelques minutes après.</span></li>`; return; }
    $("#mt-list").innerHTML = MT.list.map((m) => {
      const d = new Date(m.created_at);
      const st = m.status;
      return `<li class="mt-item" data-id="${m.id}" tabindex="0" role="button">
        <div class="mt-ic ${st}">${st === "done" ? (m.video ? "🎬" : "📝") : st === "error" ? "⚠️" : "⏳"}</div>
        <div class="mt-t"><b>${esc(m.title)}</b><span>${esc([m.lead_name, d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" }) + " à " + d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }), m.duration ? clock(m.duration) : ""].filter(Boolean).join(" · "))}</span>
          ${st === "done" && m.summary && m.summary.resume ? `<p>${esc(String(m.summary.resume).slice(0, 170))}${String(m.summary.resume).length > 170 ? "…" : ""}</p>` : ""}</div>
        <span class="mt-st ${st}">${STATUS[st] || st}</span>
      </li>`;
    }).join("");
    $$("#mt-list .mt-item").forEach((li) => {
      const go = () => openMeeting(Number(li.dataset.id));
      li.onclick = go; li.onkeydown = (e) => { if (e.key === "Enter") go(); };
    });
  }

  /* ---------- Enregistreur ---------- */
  function renderRec() {
    const b = $("#mt-rec-b");
    if (!canRecord()) {
      $("#mt-rec-sub").textContent = "Disponible sur ordinateur";
      b.innerHTML = `<p class="small" style="margin:0 0 12px">L'enregistrement d'une visio se lance depuis <b>Google Chrome sur ordinateur</b>. Sur téléphone, tu peux importer un fichier audio ou vidéo de ta réunion : tu recevras le même compte rendu.</p><label class="btn primary" for="mt-file">Importer un enregistrement</label>`;
      return;
    }
    if (MT.phase === "idle") {
      $("#mt-rec-h").textContent = "Enregistrer une réunion";
      $("#mt-rec-sub").textContent = "Ouvre ta visio Meet dans un autre onglet, puis lance l'enregistrement";
      b.innerHTML = `
        <div class="field"><label for="mt-title">Nom de la réunion</label><input id="mt-title" maxlength="120" placeholder="Ex. Découverte avec Plomberie Martin"></div>
        <div class="field"><label for="mt-lead">Prospect (facultatif)</label><input id="mt-lead" list="mt-leads" placeholder="Le compte rendu sera ajouté à sa fiche" autocomplete="off"><datalist id="mt-leads"></datalist></div>
        <label class="mt-check"><input type="checkbox" id="mt-vid" checked><span><b>Enregistrer aussi la vidéo</b><br><span class="muted">Revois la réunion et partage-la avec un lien, comme Fathom.</span></span></label>
        <label class="mt-check"><input type="checkbox" id="mt-mic" checked><span><b>Enregistrer aussi mon micro</b><br><span class="muted">Ta voix et celle de ton interlocuteur sont séparées dans la transcription.</span></span></label>
        <ol class="mt-how">
          <li>Clique sur <b>Démarrer</b>.</li>
          <li>Dans la fenêtre de Chrome, choisis l'onglet <b>Google Meet</b>.</li>
          <li>Laisse coché <b>« Partager aussi l'audio de l'onglet »</b>, puis <b>Partager</b>.</li>
        </ol>
        <button class="btn primary mt-go" id="mt-start"><span class="mt-dot"></span>Démarrer l'enregistrement</button>
        <p class="small muted" style="margin:10px 0 0">Pense à prévenir tes interlocuteurs que la réunion est enregistrée.</p>`;
      loadLeads().then((ls) => { const d = $("#mt-leads"); if (d) d.innerHTML = ls.map((l) => `<option value="${esc(l.name)}"></option>`).join(""); });
      $("#mt-start").onclick = start;
    } else if (MT.phase === "rec") {
      $("#mt-rec-h").textContent = "Enregistrement en cours";
      $("#mt-rec-sub").textContent = "Tu peux retourner sur Meet : tout est enregistré";
      b.innerHTML = `
        <div class="mt-live"><span class="mt-dot on"></span><b id="mt-clock">0:00</b></div>
        <div class="mt-meters">
          <div><span>Toi</span><div class="mt-meter"><i id="mt-m0"></i></div></div>
          <div><span>Visio</span><div class="mt-meter"><i id="mt-m1"></i></div></div>
        </div>
        <p class="small muted" id="mt-warn" style="min-height:18px;margin:6px 0 12px"></p>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn primary" id="mt-stop">Arrêter et créer le compte rendu</button><button class="btn ghost" id="mt-mute">${MT.muted ? "Réactiver mon micro" : "Couper mon micro"}</button><button class="btn quiet" id="mt-cancel">Annuler</button></div>`;
      $("#mt-stop").onclick = stop;
      $("#mt-cancel").onclick = cancel;
      $("#mt-mute").onclick = () => { MT.muted = !MT.muted; if (MT.micGain) MT.micGain.gain.value = MT.muted ? 0 : 1; $("#mt-mute").textContent = MT.muted ? "Réactiver mon micro" : "Couper mon micro"; };
    } else if (MT.phase === "sending") {
      $("#mt-rec-h").textContent = "Envoi de l'enregistrement…";
      $("#mt-rec-sub").textContent = "Ne ferme pas cet onglet";
      b.innerHTML = `<p class="small" style="margin:0">${MT.upErr ? `Connexion interrompue, nouvel essai… (${esc(MT.upErr)})` : "Encore quelques secondes."}</p>`;
    }
  }

  async function start() {
    const title = $("#mt-title").value.trim() || "Réunion";
    const lid = leadId($("#mt-lead").value);
    const withMic = $("#mt-mic").checked;
    const withVid = !!($("#mt-vid") && $("#mt-vid").checked);
    let display, mic;
    try {
      display = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: "browser" },
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false },
        preferCurrentTab: false, selfBrowserSurface: "exclude", surfaceSwitching: "include", systemAudio: "include", monitorTypeSurfaces: "exclude",
      });
    } catch (e) { if (e.name !== "NotAllowedError") toast("Partage impossible : " + e.message); return; }
    if (!display.getAudioTracks().length) {
      display.getTracks().forEach((t) => t.stop());
      bModal({ title: "Le son de la visio n'est pas partagé", cancel: "Compris", width: 480, body: `<p style="margin:0">Pour enregistrer ce que disent tes interlocuteurs, choisis l'<b>onglet</b> Google Meet (pas une fenêtre ni l'écran entier) et laisse coché <b>« Partager aussi l'audio de l'onglet »</b>.</p>` });
      return;
    }
    if (withMic) {
      try { mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
      catch { toast("Micro refusé : seul le son de la visio sera enregistré"); }
    }
    const ctx = new AudioContext();
    const merger = ctx.createChannelMerger(2);
    const dest = ctx.createMediaStreamDestination();
    dest.channelCount = 2; dest.channelCountMode = "explicit"; dest.channelInterpretation = "discrete";
    const an = [ctx.createAnalyser(), ctx.createAnalyser()];
    MT.micGain = ctx.createGain(); MT.muted = false;
    if (mic) { const s = ctx.createMediaStreamSource(mic); s.connect(MT.micGain); MT.micGain.connect(merger, 0, 0); MT.micGain.connect(an[0]); }
    const tab = ctx.createMediaStreamSource(new MediaStream(display.getAudioTracks()));
    tab.connect(merger, 0, 1); tab.connect(an[1]);
    merger.connect(dest);
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find((m) => MediaRecorder.isTypeSupported(m)) || "";
    let meeting;
    try { meeting = (await api("/meetings", { method: "POST", body: JSON.stringify({ title, lead_id: lid, mime: mime || "audio/webm", source: "live" }) })).meeting; }
    catch (e) { toast(e.message); display.getTracks().forEach((t) => t.stop()); mic && mic.getTracks().forEach((t) => t.stop()); ctx.close(); return; }
    const rec = new MediaRecorder(dest.stream, mime ? { mimeType: mime, audioBitsPerSecond: 64000 } : {});
    Object.assign(MT, { rec, ctx, display, mic, an, meeting, seq: 0, queue: Promise.resolve(), t0: Date.now(), phase: "rec", upErr: null });
    rec.ondataavailable = (e) => { if (e.data && e.data.size) upload(e.data, MT.seq++); };
    rec.onstop = finish;
    display.getVideoTracks().forEach((t) => (t.onended = () => { if (MT.phase === "rec") stop(); }));
    display.getAudioTracks().forEach((t) => (t.onended = () => { if (MT.phase === "rec") stop(); }));
    rec.start(10000);
    if (withVid) startVideo(display, mic ? MT.micGain : null, tab, ctx).catch((e) => toast("Vidéo non enregistrée : " + e.message));
    renderRec();
    MT.timer = setInterval(() => { const c = $("#mt-clock"); if (c) c.textContent = clock((Date.now() - MT.t0) / 1000); }, 500);
    meters();
    document.title = "● Enregistrement · Réunion";
  }
  /* ---------- Vidéo (onglet + son mixé), envoyée pendant la réunion ---------- */
  async function startVideo(display, micGain, tab, ctx) {
    const vt = display.getVideoTracks()[0];
    if (!vt) return;
    try { await vt.applyConstraints({ width: { max: 1280 }, height: { max: 720 }, frameRate: { max: 15 } }); } catch {}
    const mix = ctx.createMediaStreamDestination();
    if (micGain) micGain.connect(mix);
    tab.connect(mix);
    const vmime = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"].find((m) => MediaRecorder.isTypeSupported(m));
    if (!vmime) throw new Error("format vidéo non pris en charge par ce navigateur");
    await api(`/meetings/${MT.meeting.id}/video`, { method: "POST", body: JSON.stringify({ mime: vmime }) });
    const vrec = new MediaRecorder(new MediaStream([vt, ...mix.stream.getAudioTracks()]), { mimeType: vmime, videoBitsPerSecond: 900000, audioBitsPerSecond: 64000 });
    Object.assign(MT, { vrec, vOff: 0, vQueue: Promise.resolve(), vDone: new Promise((ok) => (vrec.onstop = ok)), thumb: null });
    vrec.ondataavailable = (e) => { if (e.data && e.data.size) { const start = MT.vOff; MT.vOff += e.data.size; vUpload(e.data, start); } };
    vrec.start(10000);
    // miniature après quelques secondes
    setTimeout(() => {
      try {
        const el = document.createElement("video"); el.muted = true; el.srcObject = new MediaStream([vt]);
        el.play().then(() => setTimeout(() => {
          const c = document.createElement("canvas"); const w = 640, h = Math.round(640 * (el.videoHeight || 360) / (el.videoWidth || 640));
          c.width = w; c.height = h; c.getContext("2d").drawImage(el, 0, 0, w, h);
          MT.thumb = c.toDataURL("image/jpeg", 0.72); el.srcObject = null;
        }, 400)).catch(() => {});
      } catch {}
    }, 3000);
  }
  function vUpload(blob, start) {
    const id = MT.meeting.id;
    MT.vQueue = MT.vQueue.then(async function send(tries = 0) {
      try {
        const r = await fetch(`/api/meetings/${id}/video/chunk?start=${start}`, { method: "POST", body: blob, credentials: "same-origin" });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Erreur " + r.status);
      } catch (e) {
        if (tries > 30) throw e;
        await new Promise((r) => setTimeout(r, Math.min(15000, 1000 * 2 ** Math.min(tries, 4))));
        return send(tries + 1);
      }
    });
  }
  function meters() {
    const buf = new Uint8Array(512);
    let silentTab = 0;
    const lvl = (a) => { a.getByteTimeDomainData(buf); let m = 0; for (const v of buf) m = Math.max(m, Math.abs(v - 128)); return Math.min(1, m / 60); };
    const loop = () => {
      if (MT.phase !== "rec") return;
      const a = lvl(MT.an[0]), b = lvl(MT.an[1]);
      const m0 = $("#mt-m0"), m1 = $("#mt-m1");
      if (m0) m0.style.width = (MT.muted || !MT.mic ? 0 : a * 100) + "%";
      if (m1) m1.style.width = b * 100 + "%";
      silentTab = b > 0.03 ? 0 : silentTab + 1;
      const w = $("#mt-warn");
      if (w) w.textContent = !MT.mic ? "Ton micro n'est pas enregistré." : silentTab > 60 * 45 ? "Aucun son de la visio depuis un moment : vérifie que tu as partagé le bon onglet." : "";
      MT.raf = requestAnimationFrame(loop);
    };
    loop();
  }
  function upload(blob, seq) {
    const id = MT.meeting.id;
    MT.queue = MT.queue.then(async function send(tries = 0) {
      try {
        const r = await fetch(`/api/meetings/${id}/chunk?seq=${seq}`, { method: "POST", body: blob, credentials: "same-origin" });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Erreur " + r.status);
        MT.upErr = null;
      } catch (e) {
        MT.upErr = e.message; if (MT.phase === "sending") renderRec();
        if (tries > 30) throw e;
        await new Promise((r) => setTimeout(r, Math.min(15000, 1000 * 2 ** Math.min(tries, 4))));
        return send(tries + 1);
      }
    });
  }
  function release() {
    clearInterval(MT.timer); cancelAnimationFrame(MT.raf);
    [MT.display, MT.mic].forEach((s) => s && s.getTracks().forEach((t) => t.stop()));
    try { MT.ctx && MT.ctx.close(); } catch {}
    document.title = "Biznify";
  }
  function stop() {
    if (MT.phase !== "rec") return;
    MT.acc = Math.round((Date.now() - MT.t0) / 1000);
    MT.phase = "sending"; renderRec();
    try { MT.vrec && MT.vrec.state !== "inactive" && MT.vrec.stop(); } catch {}
    try { MT.rec.stop(); } catch { finish(); }
    release();
  }
  async function finish() {
    if (MT.cancelled) { MT.cancelled = false; return; }
    try {
      await MT.queue;
      await api(`/meetings/${MT.meeting.id}/finish`, { method: "POST", body: JSON.stringify({ duration: MT.acc }) });
      if (MT.vrec) {
        await MT.vDone; await MT.vQueue;
        await api(`/meetings/${MT.meeting.id}/video/finish`, { method: "POST", body: JSON.stringify({ size: MT.vOff, duration: MT.acc, thumb: MT.thumb }) });
      }
      toast("Enregistrement envoyé : le compte rendu arrive dans quelques minutes");
    } catch (e) { toast("Envoi impossible : " + e.message); }
    MT.vrec = null;
    MT.phase = "idle"; MT.meeting = null; renderRec(); loadMeetings();
  }
  async function cancel() {
    if (!confirm("Annuler l'enregistrement ? Il sera supprimé.")) return;
    MT.cancelled = true;
    const id = MT.meeting.id;
    try { MT.rec.stop(); } catch {}
    try { MT.vrec && MT.vrec.state !== "inactive" && MT.vrec.stop(); } catch {}
    MT.vrec = null;
    release();
    MT.phase = "idle"; MT.meeting = null; renderRec();
    await MT.queue.catch(() => {});
    api(`/meetings/${id}`, { method: "DELETE" }).then(loadMeetings).catch(() => {});
  }

  /* ---------- Import d'un fichier ---------- */
  async function importFile(f) {
    if (!f) return;
    if (!/^(audio|video)\//.test(f.type)) { toast("Choisis un fichier audio ou vidéo"); return; }
    if (f.size > 600 * 1024 * 1024) { toast("Fichier trop lourd (600 Mo maximum)"); return; }
    const title = f.name.replace(/\.[^.]+$/, "").slice(0, 120) || "Réunion";
    let m;
    try { m = (await api("/meetings", { method: "POST", body: JSON.stringify({ title, mime: f.type, source: "upload" }) })).meeting; } catch (e) { toast(e.message); return; }
    const SL = 8 * 1024 * 1024;
    toast("Envoi du fichier…");
    try {
      for (let i = 0, s = 0; s < f.size; i++, s += SL) {
        const r = await fetch(`/api/meetings/${m.id}/chunk?seq=${i}`, { method: "POST", body: f.slice(s, s + SL), credentials: "same-origin" });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Erreur " + r.status);
      }
      await api(`/meetings/${m.id}/finish`, { method: "POST", body: "{}" });
      toast("Fichier envoyé : le compte rendu arrive dans quelques minutes");
    } catch (e) { toast("Envoi impossible : " + e.message); api(`/meetings/${m.id}`, { method: "DELETE" }).catch(() => {}); }
    loadMeetings();
  }

  /* ---------- Détail ---------- */
  async function openMeeting(id) {
    let m;
    try { m = (await api(`/meetings/${id}`)).meeting; } catch (e) { toast(e.message); return; }
    const s = m.summary || {};
    const li = (arr, f) => (arr && arr.length ? `<ul>${arr.map((x) => `<li>${f ? f(x) : esc(x)}</li>`).join("")}</ul>` : "");
    const sec = (t, html) => (html ? `<section class="mt-sec"><h3>${t}</h3>${html}</section>` : "");
    const temp = { chaud: "🔥 Chaud", tiède: "🌤️ Tiède", tiede: "🌤️ Tiède", froid: "🧊 Froid" }[String(s.temperature || "").toLowerCase()];
    const tx = (m.transcript || "").split("\n").map((line) => {
      const mm = /^\[(\d+):(\d{2})\]\s*([^:]+)\s*:\s*(.*)$/.exec(line);
      if (!mm) return `<p>${esc(line)}</p>`;
      const sec = Number(mm[1]) * 60 + Number(mm[2]);
      return `<p><button class="mt-ts" data-t="${sec}">${mm[1]}:${mm[2]}</button> <b class="${/Interlocuteur|Voix 2/.test(mm[3]) ? "them" : "me"}">${esc(mm[3])}</b> ${esc(mm[4])}</p>`;
    }).join("");
    const body = m.status !== "done" ? `
      <div class="mt-wait">${m.status === "error" ? `<p class="c-bad" style="margin:0 0 12px">${esc(m.error || "Erreur")}</p><button class="btn primary" id="mt-retry">Réessayer</button>` : `<p style="margin:0">${STATUS[m.status] || ""} Le compte rendu arrive dans quelques minutes, tu recevras une notification.</p>`}</div>
      ${m.video ? `<video class="mt-video" controls preload="metadata" playsinline src="${esc(m.video.src)}" style="margin-top:12px"></video>` : `<audio controls preload="metadata" src="/api/meetings/${m.id}/audio" style="width:100%;margin-top:12px"></audio>`}` : `
      ${m.video ? `<video id="mt-audio" class="mt-video" controls preload="metadata" playsinline src="${esc(m.video.src)}"></video>
        <div class="mt-share"><button class="btn ghost sm" id="mt-link">Copier le lien de la vidéo</button><a class="btn quiet sm" href="${esc(m.video.src)}?dl=1">Télécharger</a></div>`
      : `<audio id="mt-audio" controls preload="metadata" src="/api/meetings/${m.id}/audio" style="width:100%"></audio>`}
      <div class="mt-tabs seg" role="tablist"><button class="on" data-tab="sum">Compte rendu</button><button data-tab="tx">Transcription</button><button data-tab="mail">Email de suivi</button></div>
      <div data-pane="sum">
        ${temp || s.budget ? `<div class="mt-badges">${temp ? `<span>${temp}</span>` : ""}${s.budget ? `<span>💶 ${esc(s.budget)}</span>` : ""}</div>` : ""}
        ${sec("Résumé", s.resume ? `<p>${esc(s.resume)}</p>` : "")}
        ${sec("Prochaines étapes", li(s.prochaines_etapes, (x) => `<b>${esc(x.qui || "")}</b>${x.qui ? " : " : ""}${esc(x.quoi || "")}${x.quand ? ` <span class="muted">(${esc(x.quand)})</span>` : ""}`))}
        ${sec("Points clés", li(s.points_cles))}
        ${sec("Besoins exprimés", li(s.besoins))}
        ${sec("Objections", li(s.objections, (x) => `<b>${esc(x.objection || "")}</b>${x.reponse ? `<br><span class="muted">Ta réponse : ${esc(x.reponse)}</span>` : ""}`))}
        ${sec("Décisions", li(s.decisions))}
        ${sec("Moments clés", li(s.moments, (x) => `<button class="mt-ts" data-t="${(String(x.t || "0:0").split(":").reduce((a, b) => a * 60 + Number(b || 0), 0))}">${esc(x.t || "")}</button> ${esc(x.quoi || "")}`))}
      </div>
      <div data-pane="tx" hidden><div class="mt-tx">${tx || "<p class='muted'>Pas de transcription.</p>"}</div></div>
      <div data-pane="mail" hidden><textarea id="mt-mail" rows="12" style="width:100%">${esc(s.email_suivi || "")}</textarea><button class="btn primary" id="mt-copy" style="margin-top:8px">Copier l'email</button></div>`;
    const close = bModal({
      title: m.title, sub: [m.lead_name, new Date(m.created_at).toLocaleString("fr-FR", { dateStyle: "long", timeStyle: "short" }), m.duration ? clock(m.duration) : ""].filter(Boolean).join(" · "),
      cancel: "Fermer", width: 780,
      body: `<div class="mt-detail">${body}<div class="mt-foot">${m.lead_id && typeof openLead === "function" ? `<button class="btn ghost sm" id="mt-lead-open">Ouvrir la fiche prospect</button>` : ""}<button class="btn quiet sm" id="mt-del" style="color:var(--bad)">Supprimer</button></div></div>`,
    });
    const audio = $("#mt-audio");
    if (audio && audio.tagName === "VIDEO") audio.addEventListener("loadedmetadata", () => { if (audio.duration === Infinity) { audio.currentTime = 1e101; audio.addEventListener("durationchange", function f() { if (isFinite(audio.duration)) { audio.removeEventListener("durationchange", f); audio.currentTime = 0; } }); } }, { once: true });
    const lk = $("#mt-link"); if (lk) lk.onclick = async () => { try { await navigator.clipboard.writeText(m.video.url); toast("Lien copié : ton interlocuteur peut revoir la réunion"); } catch { prompt("Lien de la vidéo", m.video.url); } };
    $$(".mt-detail .mt-ts").forEach((b) => (b.onclick = () => { if (audio) { audio.currentTime = Number(b.dataset.t) || 0; audio.play().catch(() => {}); } }));
    $$(".mt-tabs button").forEach((b) => (b.onclick = () => { $$(".mt-tabs button").forEach((x) => x.classList.toggle("on", x === b)); $$(".mt-detail [data-pane]").forEach((p) => (p.hidden = p.dataset.pane !== b.dataset.tab)); }));
    const cp = $("#mt-copy"); if (cp) cp.onclick = async () => { try { await navigator.clipboard.writeText($("#mt-mail").value); toast("Email copié"); } catch { $("#mt-mail").select(); } };
    const rt = $("#mt-retry"); if (rt) rt.onclick = async () => { await api(`/meetings/${m.id}/retry`, { method: "POST", body: "{}" }); close(); loadMeetings(); };
    const lo = $("#mt-lead-open"); if (lo) lo.onclick = () => { close(); openLead(m.lead_id); };
    $("#mt-del").onclick = async () => { if (!confirm("Supprimer cette réunion et son enregistrement ?")) return; await api(`/meetings/${m.id}`, { method: "DELETE" }); close(); loadMeetings(); };
  }

  window.addEventListener("beforeunload", (e) => { if (MT.phase === "rec" || MT.phase === "sending") { e.preventDefault(); e.returnValue = ""; } });
  window.addEventListener("load", () => {
    $("#mt-file").onchange = (e) => { importFile(e.target.files[0]); e.target.value = ""; };
    const _show = window.show;
    window.show = function (v) { const r = _show.apply(this, arguments); if (v === "meetings") { if (MT.phase === "idle") renderRec(); loadMeetings(); } return r; };
    if ($("#v-meetings").classList.contains("on")) { renderRec(); loadMeetings(); }
  });
  window.openMeeting = openMeeting;
})();
