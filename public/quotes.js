/* Devis : liste, éditeur (prestations + mise en page + rédaction IA), suivi de signature */
(() => {
  const QT = { list: [], totals: null };
  const ST = {
    envoye: ["À signer", "or"], vu: ["Ouvert", "or"], signe: ["Signé", "good"], refuse: ["Refusé", "bad"], annule: ["Annulé", ""], expire: ["Expiré", "bad"],
  };
  const stKey = (x) => (x.status === "envoye" ? (x.expired ? "expire" : x.viewed_at ? "vu" : "envoye") : x.status);
  const badge = (x) => { const [l, c] = ST[stKey(x)] || [x.status, ""]; return `<span class="badge ${c}">${l}</span>`; };
  const who = (x) => (x.client && (x.client.company || x.client.name)) || "Client";
  const euroQ = (c) => ((c || 0) / 100).toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
  const num = (v) => Number(String(v ?? "").replace(/\s/g, "").replace(",", ".")) || 0;
  const isoD = (d) => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; };

  /* ---------- Panneau dans l'onglet Factures ---------- */
  function mount() {
    if ($("#qt-panel")) return;
    const head = $("#v-billing .head .actions");
    if (head && !$("#qt-new")) {
      const b = document.createElement("button");
      b.className = "btn primary"; b.id = "qt-new"; b.textContent = "Nouveau devis";
      head.insertBefore(b, $("#bl-sub") || $("#bl-new"));
      $("#bl-new").className = "btn ghost";
      b.onclick = () => openQuoteEditor({});
    }
    const p = document.createElement("div");
    p.className = "panel"; p.id = "qt-panel"; p.style.marginBottom = "20px";
    p.innerHTML = `<div class="panel-h"><h2>Devis</h2><span class="sub" id="qt-sub">Ton client signe en ligne, avec ton tampon et ta signature déjà apposés</span><button class="btn ghost sm" id="qt-settings" style="margin-left:auto">Tampon et signature</button></div><div id="qt-list"><div class="panel-b"><div class="skeleton" style="width:40%"></div></div></div>`;
    const anchor = $("#bl-list") && $("#bl-list").closest(".panel");
    anchor.parentNode.insertBefore(p, anchor);
    $("#qt-settings").onclick = openQuoteSettings;
  }
  async function loadQuotes() {
    mount();
    try { const r = await api("/quotes"); QT.list = r.quotes; QT.totals = r.totals; } catch (e) { $("#qt-list").innerHTML = `<div class="panel-b muted">${esc(e.message)}</div>`; return; }
    render();
  }
  function render() {
    const t = QT.totals || {};
    $("#qt-sub").textContent = QT.list.length ? `${euroQ(t.pending)} en attente de signature · ${euroQ(t.signed)} signés${t.rate != null ? ` · ${t.rate} % signés` : ""}` : "Ton client signe en ligne, avec ton tampon et ta signature déjà apposés";
    $("#qt-list").innerHTML = QT.list.length
      ? `<table class="table"><thead><tr><th>N°</th><th>Client</th><th class="hide-m">Émis</th><th class="r">Montant</th><th>Statut</th></tr></thead><tbody>
        ${QT.list.map((x) => `<tr data-q="${x.id}" tabindex="0"><td class="nowrap num">${esc(x.number)}</td><td class="who"><b>${esc(who(x))}</b><span>${esc(x.title || "")}</span></td>
          <td class="hide-m nowrap">${dShort(x.issue_date)}</td><td class="r num nowrap">${euroQ(x.total_cents)}</td><td>${badge(x)}</td></tr>`).join("")}</tbody></table>`
      : `<div class="panel-b"><div class="qt-empty"><b>Aucun devis pour l'instant</b><span>Décris ton offre en quelques phrases : l'IA rédige le devis, ton client le signe en ligne.</span><button class="btn primary" id="qt-first">Créer mon premier devis</button></div></div>`;
    $$("#qt-list tr[data-q]").forEach((tr) => { const go = () => openQuote(Number(tr.dataset.q)); tr.onclick = go; tr.onkeydown = (e) => { if (e.key === "Enter") go(); }; });
    const f = $("#qt-first"); if (f) f.onclick = () => openQuoteEditor({});
  }

  /* ---------- Détail ---------- */
  function openQuote(id) {
    const x = QT.list.find((q) => q.id === id); if (!x) return;
    const c = x.client || {};
    const k = stKey(x);
    const info = x.status === "signe" ? `Signé par ${esc(x.signer_name)} le ${new Date(x.signed_at).toLocaleString("fr-FR", { dateStyle: "long", timeStyle: "short" })}`
      : x.status === "refuse" ? `Refusé${x.refuse_reason ? ` : « ${esc(x.refuse_reason)} »` : ""}`
      : x.viewed_at ? `Ouvert par le client le ${dShort(x.viewed_at)}` : x.sent_at ? `Envoyé le ${dShort(x.sent_at)}, pas encore ouvert` : "Pas encore envoyé";
    const close = bModal({
      title: `Devis ${x.number}`, sub: `${who(x)} · ${euroQ(x.total_cents)}`, width: 580, cancel: "Fermer",
      body: `<div class="bl-detail">
        <div class="bl-st">${badge(x)}<span class="small muted">${info}</span></div>
        ${x.auto_invoice && x.status === "signe" ? `<p class="small" style="margin:0 0 10px">Facture automatique : ${x.deposit_invoice_id ? (x.auto_invoice_sent_at ? `envoyée au client le ${dShort(x.auto_invoice_sent_at)}` : "créée, <b>non envoyée</b> (email du client manquant ou erreur d'envoi)") : "non créée"}${x.deposit_status === "payee" ? " · <b class='c-ok'>payée</b>" : ""}</p>` : ""}
        ${x.deposit_pct && x.status === "signe" ? `<p class="small" style="margin:0 0 10px">Acompte de ${x.deposit_pct} % : ${x.deposit_status === "payee" ? "<b class='c-ok'>payé</b>" : x.deposit_token ? "facture envoyée, en attente de paiement" : "—"}</p>` : ""}
        <div class="bl-url"><input readonly value="${esc(x.url)}" aria-label="Lien du devis"><button class="btn ghost" id="qd-copy">Copier</button></div>
        <div class="bl-acts">
          <a class="btn primary" href="${esc(x.url)}" target="_blank" rel="noopener">Voir le devis</a>
          <a class="btn ghost" href="/devis/${esc(x.token)}/pdf">Télécharger le PDF</a>
          ${c.email && x.status === "envoye" && !x.expired ? `<button class="btn ghost" id="qd-send">${x.sent_at ? "Renvoyer par email" : "Envoyer par email"}</button>` : ""}
          ${x.status === "signe" && !x.invoice_id ? `<button class="btn ghost" id="qd-inv">Créer la facture${x.deposit_invoice_id ? " du solde" : ""}</button>` : ""}
          ${x.invoice_url ? `<a class="btn ghost" href="${esc(x.invoice_url)}" target="_blank" rel="noopener">Facture ${esc(x.invoice_number)}</a>` : ""}
        </div>
        <div class="bl-acts sec">
          ${x.status !== "signe" ? `<button class="btn quiet" id="qd-edit">Modifier</button>` : ""}
          <button class="btn quiet" id="qd-dup">Dupliquer</button>
          ${x.status === "envoye" ? `<button class="btn quiet" id="qd-cancel">Annuler le devis</button>` : ""}
          ${x.status === "annule" || x.status === "refuse" ? `<button class="btn quiet" id="qd-reopen">Remettre à signer</button>` : ""}
          ${x.status !== "signe" ? `<button class="btn quiet bl-del" id="qd-del">Supprimer</button>` : ""}
        </div>
        <p class="small muted" style="margin:14px 0 0">${k === "signe" ? "Le PDF contient la signature du client, ton tampon et la preuve de signature (date, IP, empreinte du document)." : "Ton client ouvre le lien, relit le devis et signe avec le doigt ou la souris. Tu reçois une notification dès qu'il l'ouvre et dès qu'il signe."}</p>
      </div>`,
    });
    const on = (s, f) => { const el = $(s); if (el) el.onclick = f; };
    on("#qd-copy", () => copy(x.url));
    on("#qd-send", async (e) => {
      const b = e.currentTarget; b.disabled = true; b.innerHTML = `<span class="spin"></span>Envoi`;
      try { await api(`/quotes/${x.id}/send`, { method: "POST", body: "{}" }); toast(`Devis envoyé à ${c.email}`); x.sent_at = new Date().toISOString(); b.textContent = "Renvoyer par email"; } catch (err) { toast(err.message); b.textContent = "Envoyer par email"; }
      b.disabled = false;
    });
    on("#qd-inv", async () => {
      try { const r = await api(`/quotes/${x.id}/invoice`, { method: "POST", body: "{}" }); toast(`Facture ${r.invoice.number} créée`); close(); await loadQuotes(); if (typeof loadBilling === "function") { await loadBilling(); openInvoice(r.invoice.id); } } catch (e) { toast(e.message); }
    });
    on("#qd-edit", () => { close(); openQuoteEditor({ quote: x }); });
    on("#qd-dup", () => { close(); openQuoteEditor({ quote: { ...x, id: null, number: null } }); });
    const setSt = async (status, msg) => { try { await api(`/quotes/${x.id}/status`, { method: "POST", body: JSON.stringify({ status }) }); toast(msg); close(); loadQuotes(); } catch (e) { toast(e.message); } };
    on("#qd-cancel", async () => { if (await confirmBox(`Annuler le devis ${x.number} ? Le client ne pourra plus le signer.`, "Annuler le devis")) setSt("annule", "Devis annulé"); });
    on("#qd-reopen", () => setSt("envoye", "Devis remis à signer"));
    on("#qd-del", async () => { if (!(await confirmBox(`Supprimer le devis ${x.number} ?`, "Supprimer"))) return; try { await api(`/quotes/${x.id}`, { method: "DELETE" }); toast("Devis supprimé"); close(); loadQuotes(); } catch (e) { toast(e.message); } });
  }

  /* ---------- Blocs de mise en page ---------- */
  const BLOCKS = {
    hero: { label: "Offre en vedette", hint: "Grand encadré sombre avec l'accroche et le prix" },
    highlights: { label: "Points forts", hint: "2 à 4 petites cartes" },
    steps: { label: "Étapes", hint: "Le déroulé (mois, phases)" },
    guarantee: { label: "Garantie", hint: "Encadré bleu" },
    callout: { label: "Encadré important", hint: "Ce qui n'est pas inclus, une précision" },
    cards: { label: "Cartes à puces", hint: "2 ou 3 cartes côte à côte" },
    table: { label: "Tableau", hint: "Scénarios, comparatif" },
    payment: { label: "Options de paiement", hint: "Le client choisit en cliquant (1, 2 ou 3 fois…), l'acompte se met à jour" },
    text: { label: "Texte", hint: "Un titre et un paragraphe" },
    pagebreak: { label: "Saut de page (PDF)", hint: "" },
  };
  const toLines = (arr, f) => (arr || []).map(f).join("\n");
  const fromLines = (v, f) => String(v || "").split("\n").map((l) => l.trim()).filter(Boolean).map((l) => f(l.split("|").map((x) => x.trim())));
  function blockForm(bl, i) {
    const d = bl.data || {};
    const F = (k, label, v, ph = "") => `<div class="field"><label>${label}</label><input data-f="${k}" value="${esc(v || "")}" placeholder="${esc(ph)}"></div>`;
    const A = (k, label, v, ph = "", rows = 3) => `<div class="field"><label>${label}</label><textarea data-f="${k}" rows="${rows}" placeholder="${esc(ph)}">${esc(v || "")}</textarea></div>`;
    const body = {
      hero: () => `<div class="bi-2">${F("eyebrow", "Petit titre", d.eyebrow, "PLAN 90 JOURS")}${F("title", "Accroche", d.title, "Vos prochains clients viennent de Google.")}</div>${A("text", "Texte", d.text)}
        <div class="bi-3">${F("price", "Prix affiché", d.price, "397 €")}${F("period", "Période", d.period, "/ mois")}${F("badge", "Pastille", d.badge, "Mise en place offerte")}</div>${A("lines", "Lignes sous le prix (une par ligne, **gras** possible)", d.lines, "Payé mois par mois · sans engagement", 2)}`,
      highlights: () => A("items", "Une ligne par point : Titre | texte", toLines(d.items, (x) => `${x.title} | ${x.text}`), "Sans risque | Paiement mensuel, vous arrêtez quand vous voulez.", 4),
      steps: () => `${F("title", "Titre", d.title, "Les 3 mois")}${A("items", "Une ligne par étape : Étiquette | Titre | texte", toLines(d.items, (x) => `${x.label} | ${x.title} | ${x.text}`), "Mois 1 | Lancement et tests | Suivi installé sous 7 jours…", 4)}`,
      guarantee: () => `${F("title", "Titre", d.title, "Notre garantie")}${A("text", "Texte (**gras** possible)", d.text, "", 4)}`,
      callout: () => `${F("title", "Titre", d.title, "Non inclus : le budget publicitaire")}${A("lead", "Phrase importante", d.lead, "", 2)}${A("bullets", "Puces (une par ligne)", d.bullets, "", 3)}`,
      cards: () => A("items", "Cartes : un titre, puis une puce par ligne commençant par « - ». Une ligne vide entre deux cartes.", (d.items || []).map((x) => `${x.title}\n${String(x.bullets || "").split("\n").filter(Boolean).map((b) => "- " + b).join("\n")}`).join("\n\n"), "Ce qu'il faut de votre côté\n- Répondre vite aux appels", 6),
      table: () => `${F("title", "Titre", d.title)}${A("intro", "Introduction", d.intro, "", 2)}${A("rows", "Lignes : la 1re est l'en-tête, colonnes séparées par |", d.rows, "Scénario | Coût / clic | Demandes\nPrudent | 4 € | environ 8", 4)}${A("note", "Note sous le tableau", d.note, "", 2)}`,
      text: () => `${F("title", "Titre", d.title)}${A("text", "Texte", d.text, "", 4)}`,
      payment: () => `${F("title", "Titre", d.title, "Choisissez votre paiement")}${A("intro", "Phrase d'introduction (facultatif)", d.intro, "Vous choisissez en combien de fois vous payez, sans frais.", 2)}
        ${A("items", "Options (2 à 4) : « Titre | acompte à la signature » (en % du total ou en €), puis une puce par ligne commençant par « - ». Une ligne vide entre deux options.", (d.items || []).map((x) => `${x.title}${x.deposit ? " | " + x.deposit : ""}\n${String(x.bullets || "").split("\n").filter(Boolean).map((b) => "- " + b).join("\n")}`).join("\n\n"), "Option 1 · En 1 fois | 100 %\n- Tout réglé à la signature\n\nOption 2 · En 2 fois sans frais | 50 %\n- 50 % à la signature\n- 50 % à la livraison\n\nOption 3 · En 3 fois sans frais | 299 €\n- 299 € à la signature", 9)}
        <p class="small muted" style="margin:0">Sur le devis, le client clique sur une option : la ligne « Acompte à la signature » se met à jour, et son choix est enregistré avec sa signature. La facture d'acompte suit l'option choisie (laisse l'acompte en % à 0).</p>`,
      pagebreak: () => `<p class="small muted" style="margin:0">Le contenu suivant commence sur une nouvelle page du PDF.</p>`,
    }[bl.type]();
    return `<div class="qb" data-i="${i}"><div class="qb-h"><b>${BLOCKS[bl.type].label}</b><span class="qb-tools"><button type="button" class="btn quiet sm" data-mv="-1" aria-label="Monter">↑</button><button type="button" class="btn quiet sm" data-mv="1" aria-label="Descendre">↓</button><button type="button" class="btn quiet sm" data-rm aria-label="Retirer">Retirer</button></span></div><div class="qb-b">${body}</div></div>`;
  }
  function readBlock(el, type) {
    const g = (k) => { const x = el.querySelector(`[data-f="${k}"]`); return x ? x.value : ""; };
    switch (type) {
      case "hero": return { eyebrow: g("eyebrow"), title: g("title"), text: g("text"), price: g("price"), period: g("period"), badge: g("badge"), lines: g("lines") };
      case "highlights": return { items: fromLines(g("items"), ([title, text]) => ({ title, text: text || "" })).slice(0, 4) };
      case "steps": return { title: g("title"), items: fromLines(g("items"), ([label, title, text]) => ({ label, title: title || "", text: text || "" })).slice(0, 4) };
      case "guarantee": case "text": return { title: g("title"), text: g("text") };
      case "callout": return { title: g("title"), lead: g("lead"), bullets: g("bullets") };
      case "cards": return { items: String(g("items")).split(/\n\s*\n/).map((chunk) => { const ls = chunk.split("\n").map((l) => l.trim()).filter(Boolean); return { title: (ls[0] || "").replace(/^-\s*/, ""), bullets: ls.slice(1).map((l) => l.replace(/^-\s*/, "")).join("\n") }; }).filter((x) => x.title).slice(0, 3) };
      case "table": return { title: g("title"), intro: g("intro"), rows: g("rows"), note: g("note") };
      case "payment": return { title: g("title"), intro: g("intro"), items: String(g("items")).split(/\n\s*\n/).map((chunk) => { const ls = chunk.split("\n").map((l) => l.trim()).filter(Boolean); const [title, deposit] = (ls[0] || "").replace(/^-\s*/, "").split("|").map((x) => x.trim()); return { title: title || "", deposit: deposit || "", bullets: ls.slice(1).map((l) => l.replace(/^-\s*/, "")).join("\n") }; }).filter((x) => x.title).slice(0, 4) };
      default: return {};
    }
  }

  /* ---------- Éditeur ---------- */
  async function openQuoteEditor({ quote = null, lead = null } = {}) {
    let bs; try { bs = await api("/billing/settings"); } catch { bs = { vatRate: 0, depositPct: 0, quoteValidityDays: 30 }; }
    const leads = (CRM.leads && CRM.leads.length ? CRM.leads : (await api("/pipeline").catch(() => ({ leads: [] }))).leads) || [];
    if (!CRM.leads.length) CRM.leads = leads;
    const label = (l) => (l ? `${l.company || crmName(l) || ""}${l.company && crmName(l) ? " — " + crmName(l) : ""} #${l.id}` : "");
    if (!lead && quote && quote.lead_id) lead = leads.find((l) => l.id === quote.lead_id) || null;
    const editing = !!(quote && quote.id);
    const c = quote ? quote.client || {} : { name: lead ? crmName(lead) : "", company: lead ? lead.company || "" : "", email: lead ? lead.email || "" : "", address: lead && lead.city ? lead.city : "", vat: "", role: "" };
    let items = quote ? quote.items.map((it) => ({ label: it.label, sub: it.sub || "", benefit: it.benefit || "", qty: it.qty, unit: it.unit_cents / 100, tag: it.tag || "" })) : [{ label: "", sub: "", benefit: "", qty: 1, unit: "", tag: "" }];
    let blocks = quote ? JSON.parse(JSON.stringify(quote.blocks || [])) : [];
    let clientLogo = quote ? quote.client_logo || null : null;
    const until = new Date(Date.now() + (bs.quoteValidityDays || 30) * 864e5);
    bModal({
      title: editing ? `Modifier le devis ${quote.number}` : "Nouveau devis",
      sub: editing ? "" : "Ton client reçoit un lien, relit le devis et le signe en ligne. Ton tampon et ta signature sont déjà apposés.",
      go: editing ? "Enregistrer" : "Créer le devis", width: 920,
      body: `
      <div class="qe-ai">
        <div class="qe-ai-h"><b>✨ Rédiger avec l'IA</b><span class="small muted">Décris l'offre comme à l'oral : l'IA remplit les prestations et la mise en page. Tu relis et ajustes.</span></div>
        <textarea id="qe-brief" rows="3" placeholder="Ex. Gestion Google Ads pour Transigo, coursier à Paris. 397 € par mois sans engagement, plan conseillé 3 mois. Mise en place offerte, 2 campagnes (particuliers et pros), rapport mensuel, garantie : un mois offert si on ne tient pas nos engagements. Le budget pub n'est pas inclus."></textarea>
        <div style="display:flex;justify-content:flex-end;margin-top:8px"><button type="button" class="btn primary" id="qe-ai-go">Rédiger le devis</button></div>
      </div>
      <h3 class="qe-h">Client</h3>
      <div class="field"><label for="qe-lead">Prospect (facultatif)</label><input id="qe-lead" list="qe-leads" placeholder="Rechercher un prospect…" value="${esc(label(lead))}"><datalist id="qe-leads">${leads.map((l) => `<option value="${esc(label(l))}"></option>`).join("")}</datalist></div>
      <div class="bi-2">
        <div class="field"><label for="qe-company">Entreprise du client</label><input id="qe-company" value="${esc(c.company)}"></div>
        <div class="field"><label for="qe-name">Nom du contact</label><input id="qe-name" value="${esc(c.name)}"></div>
        <div class="field"><label for="qe-role">Fonction</label><input id="qe-role" value="${esc(c.role || "")}" placeholder="Ex. président"></div>
        <div class="field"><label for="qe-email">Email</label><input id="qe-email" type="email" value="${esc(c.email)}" placeholder="client@entreprise.fr"></div>
      </div>
      <div class="bi-2"><div class="field"><label for="qe-addr">Adresse</label><textarea id="qe-addr" style="min-height:58px">${esc(c.address)}</textarea></div>
        <div class="field"><label>Logo du client (facultatif)</label><div class="qe-logo"><span id="qe-logo-prev"></span><label class="btn ghost sm" for="qe-logo-file">Choisir</label><input type="file" id="qe-logo-file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden><button type="button" class="btn quiet sm" id="qe-logo-rm">Retirer</button></div></div></div>
      <h3 class="qe-h">Offre</h3>
      <div class="field"><label for="qe-title">Objet</label><input id="qe-title" value="${esc(quote ? quote.title : "")}" placeholder="Ex. Gestion Google Ads, plan 90 jours"></div>
      <div class="qe-blocks" id="qe-before"></div>
      <div class="field"><label for="qe-itemsTitle">Titre des prestations</label><input id="qe-itemsTitle" value="${esc(quote ? quote.items_title || "" : "")}" placeholder="Ce que vous recevez"></div>
      <div class="field"><label>Prestations</label><div class="qe-lines" id="qe-lines"></div><button class="btn quiet" type="button" id="qe-add">+ Ajouter une prestation</button></div>
      <div class="bi-3">
        <div class="field"><label for="qe-vat">TVA (%)</label><input id="qe-vat" inputmode="decimal" value="${esc(String(quote ? quote.vat_rate : bs.vatRate ?? 0).replace(".", ","))}"></div>
        <div class="field"><label for="qe-dep">Acompte à la signature (%)</label><input id="qe-dep" inputmode="numeric" value="${esc(String(quote ? quote.deposit_pct : bs.depositPct || 0))}"></div>
        <div class="field"><label for="qe-tl">Libellé du total</label><input id="qe-tl" value="${esc(quote ? quote.total_label || "" : "")}" placeholder="Total"></div>
      </div>
      <div class="field qe-auto"><label for="qe-auto">Facture automatique à la signature</label>
        <select id="qe-auto"><option value="">Non : je crée la facture moi-même</option><option value="total">Oui : facturer le total du devis</option><option value="amount">Oui : facturer un montant précis</option></select>
        <div id="qe-auto-amt" hidden style="margin-top:8px"><input id="qe-auto-eur" inputmode="decimal" placeholder="Montant TTC en € (ex. 397)" value="${esc(quote && quote.auto_invoice_cents ? String(quote.auto_invoice_cents / 100).replace(".", ",") : "")}"></div>
        <p class="small muted" style="margin:6px 0 0" id="qe-auto-hint">À la signature, la facture est créée avec son bouton de paiement et envoyée par email au client. Remplace l'acompte.</p>
      </div>
      <div class="bi-2">
        <div class="field"><label for="qe-rows">Lignes de résumé au-dessus du total (Libellé | valeur)</label><textarea id="qe-rows" rows="2" placeholder="Gestion Google Ads, par mois | 397,00 €&#10;Durée conseillée du plan | 3 mois">${esc((quote && quote.total_rows || []).map((r) => `${r.label} | ${r.value}`).join("\n"))}</textarea></div>
        <div class="field"><label for="qe-tn">Phrase sous le total</label><textarea id="qe-tn" rows="2" placeholder="Facturé 397 € chaque mois, sans engagement.">${esc(quote ? quote.totals_note || "" : "")}</textarea></div>
      </div>
      <div class="bi-total" id="qe-total"></div>
      <div class="qe-blocks" id="qe-after"></div>
      <div class="qe-addblock"><label for="qe-bt" class="small muted">Ajouter à la mise en page</label><div style="display:flex;gap:8px"><select id="qe-bt">${Object.entries(BLOCKS).map(([k, v]) => `<option value="${k}">${v.label}${v.hint ? " · " + v.hint : ""}</option>`).join("")}</select><button type="button" class="btn ghost" id="qe-bt-add">Ajouter</button></div></div>
      <h3 class="qe-h">Dates et note</h3>
      <div class="bi-3">
        <div class="field"><label for="qe-issue">Date d'émission</label><input id="qe-issue" type="date" value="${quote && quote.issue_date && editing ? isoD(quote.issue_date) : isoD(new Date())}"></div>
        <div class="field"><label for="qe-until">Valable jusqu'au</label><input id="qe-until" type="date" value="${quote && quote.valid_until && editing ? isoD(quote.valid_until) : isoD(until)}"></div>
        <div></div>
      </div>
      <div class="field" style="margin-bottom:0"><label for="qe-notes">Note sur le devis</label><textarea id="qe-notes" style="min-height:58px" placeholder="Facultatif">${esc(quote ? quote.notes || "" : "")}</textarea></div>`,
      onGo: async () => {
        const l = pick();
        syncBlocks();
        const body = {
          leadId: l ? l.id : null,
          client: { company: $("#qe-company").value, name: $("#qe-name").value, role: $("#qe-role").value, email: $("#qe-email").value, address: $("#qe-addr").value },
          title: $("#qe-title").value, items: readItems(), vatRate: $("#qe-vat").value, depositPct: $("#qe-auto").value ? 0 : $("#qe-dep").value,
          autoInvoice: $("#qe-auto").value || null, autoInvoiceEuros: $("#qe-auto-eur").value,
          itemsTitle: $("#qe-itemsTitle").value, totalLabel: $("#qe-tl").value, totalsNote: $("#qe-tn").value,
          totalRows: fromLines($("#qe-rows").value, ([label, value]) => ({ label, value: value || "" })),
          blocks, clientLogo, issueDate: $("#qe-issue").value, validUntil: $("#qe-until").value, notes: $("#qe-notes").value,
        };
        const r = editing ? await api(`/quotes/${quote.id}`, { method: "PATCH", body: JSON.stringify(body) }) : await api("/quotes", { method: "POST", body: JSON.stringify(body) });
        toast(editing ? "Devis enregistré" : `Devis ${r.quote.number} créé`);
        if (!$("#v-billing").classList.contains("on")) show("billing");
        await loadQuotes();
        openQuote(r.quote.id);
        return false;
      },
    });
    function pick() { const m = $("#qe-lead").value.match(/#(\d+)\s*$/); return m ? leads.find((x) => x.id === Number(m[1])) || null : null; }
    $("#qe-lead").addEventListener("change", () => {
      const l = pick(); if (!l) return;
      if (!$("#qe-company").value) $("#qe-company").value = l.company || "";
      if (!$("#qe-name").value) $("#qe-name").value = crmName(l);
      if (!$("#qe-email").value && l.email) $("#qe-email").value = l.email;
      if (!$("#qe-addr").value && l.city) $("#qe-addr").value = l.city;
    });
    // logo client
    const logoPrev = () => { $("#qe-logo-prev").innerHTML = clientLogo ? `<img src="${clientLogo}" alt="Logo du client">` : `<span class="small muted">Aucun</span>`; $("#qe-logo-rm").hidden = !clientLogo; };
    logoPrev();
    $("#qe-logo-file").onchange = (e) => { const f = e.target.files[0]; if (!f) return; if (f.size > 280 * 1024) { toast("Logo trop lourd (280 Ko max)"); return; } const rd = new FileReader(); rd.onload = () => { clientLogo = rd.result; logoPrev(); }; rd.readAsDataURL(f); };
    $("#qe-logo-rm").onclick = () => { clientLogo = ""; logoPrev(); };
    // prestations
    function lineRow(it, k) {
      return `<div class="qe-line" data-k="${k}">
        <div class="qe-l1"><input class="ql-l" aria-label="Prestation" placeholder="Prestation" value="${esc(it.label)}"><input class="ql-q" aria-label="Quantité" inputmode="decimal" value="${esc(String(it.qty).replace(".", ","))}"><input class="ql-u" aria-label="Prix unitaire HT" inputmode="decimal" placeholder="Prix HT" value="${esc(it.unit === "" ? "" : String(it.unit).replace(".", ","))}">
          <select class="ql-t" aria-label="Mention à la place du prix"><option value="">Prix</option>${["Inclus", "Offert", "À définir"].map((t) => `<option ${it.tag === t ? "selected" : ""}>${t}</option>`).join("")}</select><span class="ql-tot num"></span><button class="btn quiet bi-rm" type="button" aria-label="Retirer la prestation">×</button></div>
        <div class="qe-l2"><input class="ql-s" aria-label="Précision" placeholder="Précision (facultatif)" value="${esc(it.sub)}"><input class="ql-b" aria-label="Ce que cela apporte" placeholder="Ce que cela apporte au client (facultatif)" value="${esc(it.benefit)}"></div></div>`;
    }
    function drawLines() {
      $("#qe-lines").innerHTML = items.map(lineRow).join("");
      $$("#qe-lines .bi-rm").forEach((b) => (b.onclick = () => { syncItems(); const k = Number(b.closest(".qe-line").dataset.k); if (items.length > 1) { items.splice(k, 1); drawLines(); } }));
      $$("#qe-lines input, #qe-lines select").forEach((x) => (x.oninput = recalc));
      recalc();
    }
    function syncItems() { $$("#qe-lines .qe-line").forEach((r) => { items[Number(r.dataset.k)] = { label: r.querySelector(".ql-l").value, sub: r.querySelector(".ql-s").value, benefit: r.querySelector(".ql-b").value, qty: r.querySelector(".ql-q").value, unit: r.querySelector(".ql-u").value, tag: r.querySelector(".ql-t").value }; }); }
    function readItems() { syncItems(); return items.map((it) => ({ label: it.label, sub: it.sub, benefit: it.benefit, qty: num(it.qty), unit: it.tag ? 0 : num(it.unit), tag: it.tag })).filter((it) => it.label.trim() && it.qty > 0); }
    function recalc() {
      let sub = 0;
      $$("#qe-lines .qe-line").forEach((r) => {
        const tag = r.querySelector(".ql-t").value;
        r.querySelector(".ql-u").disabled = !!tag;
        const t = tag ? 0 : Math.round(num(r.querySelector(".ql-q").value) * Math.round(num(r.querySelector(".ql-u").value) * 100));
        sub += t; r.querySelector(".ql-tot").textContent = tag || (t ? euroQ(t) : "");
      });
      const vat = Math.round(sub * num($("#qe-vat").value) / 100);
      const dep = Math.round((sub + vat) * num($("#qe-dep").value) / 100);
      $("#qe-total").innerHTML = `<span>Total HT <b class="num">${euroQ(sub)}</b></span><span>TVA <b class="num">${euroQ(vat)}</b></span>${dep ? `<span>Acompte <b class="num">${euroQ(dep)}</b></span>` : ""}<span class="tt">Total <b class="num">${euroQ(sub + vat)}</b></span>`;
    }
    $("#qe-add").onclick = () => { syncItems(); items.push({ label: "", sub: "", benefit: "", qty: 1, unit: "", tag: "" }); drawLines(); const ls = $$("#qe-lines .ql-l"); ls[ls.length - 1].focus(); };
    $("#qe-vat").oninput = recalc; $("#qe-dep").oninput = recalc;
    const autoSync = () => { const v = $("#qe-auto").value; $("#qe-auto-amt").hidden = v !== "amount"; $("#qe-dep").disabled = !!v; };
    $("#qe-auto").value = quote && quote.auto_invoice || ""; $("#qe-auto").onchange = autoSync; autoSync();
    // blocs
    const BEFORE = new Set(["hero", "highlights", "steps", "guarantee"]);
    const place = (b) => b.place || (BEFORE.has(b.type) ? "before" : "after");
    function syncBlocks() { $$(".qe-blocks .qb").forEach((el) => { const i = Number(el.dataset.i); blocks[i] = { ...blocks[i], data: readBlock(el, blocks[i].type) }; }); }
    function drawBlocks() {
      const html = (p) => blocks.map((b, i) => (place(b) === p ? blockForm(b, i) : "")).join("");
      $("#qe-before").innerHTML = html("before"); $("#qe-after").innerHTML = html("after");
      $$(".qe-blocks .qb").forEach((el) => {
        const i = Number(el.dataset.i);
        el.querySelector("[data-rm]").onclick = () => { syncBlocks(); blocks.splice(i, 1); drawBlocks(); };
        el.querySelectorAll("[data-mv]").forEach((b) => (b.onclick = () => {
          syncBlocks(); const d = Number(b.dataset.mv);
          let j = i + d; while (j >= 0 && j < blocks.length && place(blocks[j]) !== place(blocks[i])) j += d;
          if (j < 0 || j >= blocks.length) return;
          [blocks[i], blocks[j]] = [blocks[j], blocks[i]]; drawBlocks();
        }));
      });
    }
    $("#qe-bt-add").onclick = () => { syncBlocks(); const t = $("#qe-bt").value; blocks.push({ type: t, data: t === "steps" ? { title: "Les étapes" } : t === "guarantee" ? { title: "Notre garantie" } : {} }); drawBlocks(); const all = $$(".qe-blocks .qb"); const last = $(`.qe-blocks .qb[data-i="${blocks.length - 1}"]`) || all[all.length - 1]; last && last.scrollIntoView({ behavior: "smooth", block: "center" }); };
    // IA
    $("#qe-ai-go").onclick = async (e) => {
      const b = e.currentTarget; const brief = $("#qe-brief").value.trim();
      if (brief.length < 15) { toast("Décris l'offre en quelques phrases"); $("#qe-brief").focus(); return; }
      b.disabled = true; b.innerHTML = `<span class="spin"></span>Rédaction… (20 s environ)`;
      try {
        const r = await api("/quotes/ai", { method: "POST", body: JSON.stringify({ brief, client: { company: $("#qe-company").value, name: $("#qe-name").value }, vatRate: $("#qe-vat").value }) });
        if (r.title) $("#qe-title").value = r.title;
        if (r.itemsTitle) $("#qe-itemsTitle").value = r.itemsTitle;
        if (r.totalLabel) $("#qe-tl").value = r.totalLabel;
        if (r.totalsNote) $("#qe-tn").value = r.totalsNote;
        if (r.totalRows && r.totalRows.length) $("#qe-rows").value = r.totalRows.map((x) => `${x.label} | ${x.value}`).join("\n");
        if (r.items && r.items.length) { items = r.items.map((it) => ({ label: it.label, sub: it.sub, benefit: it.benefit, qty: it.qty, unit: it.unit || "", tag: it.tag || "" })); drawLines(); }
        if (r.blocks && r.blocks.length) { blocks = r.blocks; drawBlocks(); }
        toast("Devis rédigé : relis et ajuste avant de créer");
      } catch (err) { toast(err.message); }
      b.disabled = false; b.textContent = "Rédiger à nouveau";
    };
    drawLines(); drawBlocks();
  }

  /* ---------- Réglages : tampon, signature, conditions ---------- */
  function sigPad(canvas, onChange) {
    const ctx = canvas.getContext("2d"); let down = false, last = null, has = false;
    const size = () => { const r = canvas.getBoundingClientRect(), d = window.devicePixelRatio || 1; canvas.width = r.width * d; canvas.height = r.height * d; ctx.scale(d, d); ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#0B1A4A"; ctx.lineWidth = 2.4; };
    size();
    const p = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    canvas.onpointerdown = (e) => { down = true; last = p(e); canvas.setPointerCapture(e.pointerId); };
    canvas.onpointermove = (e) => { if (!down) return; const q = p(e); ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(q.x, q.y); ctx.stroke(); last = q; if (!has) { has = true; onChange && onChange(true); } };
    canvas.onpointerup = canvas.onpointercancel = () => (down = false);
    return {
      clear() { ctx.clearRect(0, 0, canvas.width, canvas.height); has = false; onChange && onChange(false); },
      has: () => has,
      png() {
        const w = canvas.width, h = canvas.height, d = ctx.getImageData(0, 0, w, h).data; let x0 = w, y0 = h, x1 = 0, y1 = 0;
        for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (d[(y * w + x) * 4 + 3] > 10) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        if (x1 <= x0) return null;
        const m = 10; x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(w, x1 + m); y1 = Math.min(h, y1 + m);
        const o = document.createElement("canvas"); o.width = x1 - x0; o.height = y1 - y0; o.getContext("2d").drawImage(canvas, x0, y0, o.width, o.height, 0, 0, o.width, o.height);
        return o.toDataURL("image/png");
      },
    };
  }
  function openQuoteSettings() {
    api("/billing/settings").then((s) => {
      let stamp = s.stamp || null, osig = s.ownerSignature || null, pad = null;
      bModal({
        title: "Devis : tampon et signature", sub: "Ils sont apposés automatiquement sur chaque devis, à côté de la signature de ton client.", width: 720,
        body: `
          <div class="qs-grid">
            <div class="field"><label>Tampon de l'entreprise</label><div class="qs-stamp" id="qs-stamp"></div>
              <div class="qs-acts"><label class="btn ghost sm" for="qs-stamp-file">Importer mon tampon (PNG)</label><input type="file" id="qs-stamp-file" accept="image/png,image/jpeg" hidden><button type="button" class="btn quiet sm" id="qs-stamp-auto">Tampon automatique</button></div>
              <div class="hint small muted">Sans import, un tampon rond est créé avec le nom et le numéro de ta société.</div></div>
            <div class="field"><label>Ta signature</label><div class="qs-sig" id="qs-sig"></div>
              <div class="qs-acts"><button type="button" class="btn ghost sm" id="qs-sig-draw">Dessiner ma signature</button><label class="btn quiet sm" for="qs-sig-file">Importer (PNG)</label><input type="file" id="qs-sig-file" accept="image/png" hidden><button type="button" class="btn quiet sm" id="qs-sig-rm">Retirer</button></div></div>
          </div>
          <div class="bi-2">
            <div class="field"><label for="qs-signer">Signataire (nom, fonction)</label><input id="qs-signer" value="${esc(s.signerName || "")}" placeholder="Yanis Fekraoui, directeur"></div>
            <div class="field"><label for="qs-prefix">Préfixe des numéros de devis</label><input id="qs-prefix" value="${esc(s.quotePrefix || "DV")}" maxlength="8"></div>
            <div class="field"><label for="qs-days">Validité par défaut (jours)</label><input id="qs-days" inputmode="numeric" value="${esc(String(s.quoteValidityDays || 30))}"></div>
            <div class="field"><label for="qs-dep">Acompte par défaut (%)</label><input id="qs-dep" inputmode="numeric" value="${esc(String(s.depositPct || 0))}"></div>
          </div>
          <div class="field" style="margin-bottom:0"><label for="qs-terms">Conditions sous « Bon pour accord »</label><textarea id="qs-terms" rows="3">${esc(s.quoteTerms || "")}</textarea></div>`,
        onGo: async () => {
          if (pad && pad.has()) osig = pad.png();
          const body = { stamp, ownerSignature: osig, signerName: $("#qs-signer").value.trim(), quotePrefix: $("#qs-prefix").value.trim(), quoteValidityDays: num($("#qs-days").value), depositPct: num($("#qs-dep").value), quoteTerms: $("#qs-terms").value };
          await api("/billing/settings", { method: "PUT", body: JSON.stringify(body) });
          toast("Réglages des devis enregistrés");
        },
      });
      const drawStamp = () => { $("#qs-stamp").innerHTML = stamp ? `<img src="${stamp}" alt="Tampon">` : `<img src="/api/quotes/stamp.svg?t=${Date.now()}" alt="Tampon automatique">`; $("#qs-stamp-auto").hidden = !stamp; };
      const drawSig = () => { pad = null; $("#qs-sig").innerHTML = osig ? `<img src="${osig}" alt="Signature">` : `<span class="small muted">Pas encore de signature</span>`; $("#qs-sig-rm").hidden = !osig; };
      drawStamp(); drawSig();
      const read = (f, max, cb) => { if (!f) return; if (f.size > max) { toast("Image trop lourde (500 Ko max)"); return; } const rd = new FileReader(); rd.onload = () => cb(rd.result); rd.readAsDataURL(f); };
      $("#qs-stamp-file").onchange = (e) => read(e.target.files[0], 500 * 1024, (d) => { stamp = d; drawStamp(); });
      $("#qs-stamp-auto").onclick = () => { stamp = null; drawStamp(); };
      $("#qs-sig-file").onchange = (e) => read(e.target.files[0], 500 * 1024, (d) => { osig = d; drawSig(); });
      $("#qs-sig-rm").onclick = () => { osig = null; drawSig(); };
      $("#qs-sig-draw").onclick = () => {
        $("#qs-sig").innerHTML = `<canvas class="qs-pad" aria-label="Signe ici avec la souris ou le doigt"></canvas><button type="button" class="btn quiet sm qs-clear">Effacer</button>`;
        pad = sigPad($("#qs-sig canvas"));
        $("#qs-sig .qs-clear").onclick = () => pad.clear();
      };
    });
  }

  window.addEventListener("load", () => {
    const _show = window.show;
    window.show = function (v) { const r = _show.apply(this, arguments); if (v === "billing") loadQuotes(); return r; };
    if ($("#v-billing") && $("#v-billing").classList.contains("on")) loadQuotes();
  });
  window.openQuoteEditor = openQuoteEditor;
  window.loadQuotes = loadQuotes;
})();
