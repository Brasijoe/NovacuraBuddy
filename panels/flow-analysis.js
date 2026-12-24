/* Flow Analysis tab. Ported from the standalone "Novacura Flow Analysis" extension (v2.12.0), laid out in Buddy's design.
 *
 *  - Analyse: errors and warnings per step, phrases and translations, IFS projections / PL/SQL APIs / views, the APPs10 table
 *    (export as Excel or CSV), for the open flow, a package or an organisation (lib/flow-analysis/analysis.js, render.js).
 *  - Search: text search over every flow, component, page and module below the scope (search.js).
 *  - Versions: the open flow against every environment's deployed version, any older committed version or the unsaved
 *    changes, down to the changed steps and fields inside every changed asset (diff.js).
 *  - Export: the flow with everything it uses as a zip of JSON and FlowScript files (flow-export.js).
 *  - Flow variables: on the Hub's Variables page, every variable with the applications and steps that use it (flow-variables.js).
 *  - Steps in the results open in the Designer, and other flows in a new tab that takes the results along (as in the extension).
 *
 * Everything is read-only, except activating an entity in IFS (one confirmed click per entity, entities part at the bottom). All Flow calls go through the background page (FA_HUB), which only lets read calls pass
 * (lib/flow-analysis/hub.js). Like the extension, the tab follows the active Hub tab (FLOW_CONTEXT, lib/flow-analysis/hub-context.js):
 * a flow in the Designer, a package page, or the organisation, whose hierarchy is shown straight away (click a package or app to analyse it). */
(function () {
  "use strict";
  const A = window.NovacuraAnalysis, D = window.NovacuraDiff, P = window.NovacuraPanel, X = window.NovacuraExport, H = window.NovacuraHub, S = window.NovacuraSearch, U = window.NovacuraFlowVariables;
  const $ = (id) => document.getElementById(id);
  const E = P.escapeHtml;
  const shortId = (id) => `${String(id).slice(0, 8)}…`;

  const st = {
    inited: false, hasToken: false, hub: null, orgId: null, itemId: null, versionId: null, // what the Hub tab shows (lib/flow-analysis/hub-context.js)
    busy: false, ctxKey: "",
    root: null, tree: null, rows: [], resultName: "", mode: "package", shownFor: "", fromOrg: null, drillScope: null,
    folded: new Set(), // the cards of the analysis that are folded
    searchCache: null, deployedDef: null, historyState: null, compareBack: "", lastBatchSize: -1,
    tab: null, shown: { kind: "none" } // the browser tab this panel belongs to; what the results area shows (analysis | search | org | other)
  };
  const names = new Map(); // cached names: org:<id>, pkg:<id>, item:<id>
  const flowCtx = () => (st.orgId && st.itemId ? { kind: "item", org: st.orgId, item: st.itemId, version: st.versionId } : null);

  // ---------------- context (what the Hub tab shows: a flow in the Designer, a package page or the organisation) ----------------
  async function nameOf(kind, id, load) {
    const key = `${kind}:${id}`;
    if (!names.has(key)) names.set(key, load().catch(() => null));
    return (await names.get(key)) || id;
  }
  const orgName = (org) => nameOf("org", org, async () => ((await H.getWhoAmI()).organizations || []).find((o) => o.id === org)?.name);
  const pkgName = (org, p) => nameOf("pkg", p, async () => (await H.getPackages(org)).find((x) => x.id === p)?.name);
  const itemName = (org, i) => nameOf("item", i, async () => (await H.getItemDefinition(org, i)).name);

  const verText = (def) => (def && def.lastCommittedVersionNumber != null ? `v${def.lastCommittedVersionNumber}${def.hasChanges ? " + unsaved changes" : ""}` : "");

  /** Flow name with its current version (fresh from Flow each time) and, with an older version open, that version's number. */
  async function flowLine(c) {
    const def = await H.getItemDefinition(c.org, c.item).catch(() => null);
    const name = (def && def.name) || (await itemName(c.org, c.item));
    let ver = verText(def);
    if (c.version) {
      st.lastBatchSize = 1;
      const b = await H.getVersionsBatch(c.org, [{ itemId: c.item, versionId: c.version }]).catch(() => null);
      const f = findVersion(b, c.version, 0);
      ver = `viewing ${f && f.number != null ? `v${f.number}` : "an older version"}${ver ? ` · current ${ver}` : ""}`;
    }
    return `<dt>Flow</dt><dd>${E(name)}${ver ? `<span class="fa-ver-badge">${E(ver)}</span>` : ""}</dd>`;
  }

  async function showContext() {
    const c = st.hub, box = $("faContext");
    $("faOpenHint").hidden = !!c;
    box.hidden = !c;
    if (!c) return;
    if (onVariables(c) && !st.busy && st.shownFor !== `variables:${c.org}`) showVariablesStart();
    const line = (k, v) => `<dt>${k}</dt><dd>${E(v)}</dd>`;
    box.innerHTML = line("Organisation", "…");
    if (!(await ensureSignIn())) return;
    const parts = [line("Organisation", await orgName(c.org))];
    if (c.kind === "package") parts.push(line("Package", await pkgName(c.org, c.package)));
    if (c.kind === "item") parts.push(await flowLine(c));
    if (c === st.hub) box.innerHTML = parts.join(""); // the Hub tab may have moved on while the names loaded
    if (c === st.hub && c.kind === "org" && !onVariables(c) && !st.busy && st.shownFor !== `org:${c.org}`) analyse({ org: c.org, scope: "org" }); // the organisation page shows its hierarchy straight away
  }

  /** From the 5 s poll (and the tab opening): follows the active Hub tab while the tab is shown. */
  async function refreshState(first) {
    if (document.getElementById("panel-flow-analysis").hidden) return;
    const ctx = await send({ type: "FLOW_CONTEXT" });
    if (!ctx || !ctx.ok) return;
    st.tab = (await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []))[0] || null;
    st.hasToken = !!ctx.hasFlowToken;
    const hub = ctx.hub || null;
    const key = `${JSON.stringify(hub)}|${st.hasToken}`;
    const changed = key !== st.ctxKey;
    if (changed) {
      st.ctxKey = key;
      st.hub = hub;
      st.orgId = hub ? hub.org : null;
      st.itemId = hub && hub.kind === "item" ? hub.item : null;
      st.versionId = hub && hub.kind === "item" ? hub.version || null : null;
      if (st.drillScope && (!hub || st.drillScope.org !== hub.org || hub.kind !== "org")) st.drillScope = null; // the Hub tab moved on
      updateUi();
      await showContext();
    } else if (first) { await showContext(); }
    updateUi();
  }

  // ---------------- sign-in (as in the extension: reload the Hub tab to pick up the Hub's own token) ----------------
  let signingIn = null; // one Hub reload at a time
  function ensureSignIn(force = false) {
    if (!signingIn) signingIn = doSignIn(force).finally(() => { signingIn = null; });
    return signingIn;
  }
  async function doSignIn(force) {
    const s = $("faSessionHint");
    if (!force && st.hasToken) { s.hidden = true; return true; }
    s.hidden = false; s.textContent = "Not signed in: reloading the Hub page to pick up your sign-in…";
    const r = await send({ type: "FA_SIGNIN", force });
    if (r && r.ok) { st.hasToken = true; s.hidden = true; return true; }
    s.textContent = "No Hub sign-in. Sign in on build.novacura.com in this tab; the panel updates by itself.";
    return false;
  }

  /** The package an application or component belongs to: an id from its packageInfo, else the package whose products list it. */
  async function packageOf(org, item, def) {
    const all = await H.getPackages(org), hints = new Set();
    (function collect(v) { if (typeof v === "string") hints.add(v); else if (v && typeof v === "object") Object.values(v).forEach(collect); })(def && def.packageInfo);
    const hit = all.find((p) => hints.has(p.id));
    if (hit) return hit;
    for (const p of all) if ((await H.getProducts(org, p.id)).some((x) => x.id === item)) return p;
    return null;
  }

  // ---------------- what the buttons act on ----------------
  /** What the Hub tab shows: {kind: item|package|org, org, item|package}, or null when the active tab is not a Hub page. */
  const target = () => st.hub;
  const onVariables = (c) => !!c && c.kind === "org" && c.page === "variables";

  function updateUi() {
    const t = target(), ctx = flowCtx(), busy = st.busy, item = !!(t && ctx);
    $("panel-flow-analysis").classList.toggle("fa-off", !st.hub); // inactive while the active tab is not build.novacura.com
    $("faAnalyseBtn").textContent = t ? { item: "Analyse flow", package: "Analyse package", org: onVariables(t) ? "Analyse flow variables" : "Refresh" }[t.kind] : "Analyse";
    $("faAnalyseBtn").disabled = busy || !t;
    $("faIgnoreSys").parentElement.hidden = !!t && t.kind === "org"; // nothing is analysed on the organisation page
    $("faSearchForm").hidden = $("faSearchChecks").hidden = !t;
    $("faSearchBtn").disabled = busy || !t;
    const sc = st.drillScope || t;
    $("faSearchQ").placeholder = sc ? { item: "Search this flow and its components", package: "Search all apps in this package", org: "Search all apps in the organisation" }[sc.kind] : "Search text";
    $("faVersionsBtn").hidden = !item || !!st.versionId; // only on the current version
    $("faVersionsBtn").disabled = busy;
    $("faOlderBtn").hidden = !item || !st.versionId; // only while an older version is open
    $("faOlderBtn").disabled = busy;
    updateOpenLinks();
  }

  // ---------------- analysis ----------------
  const result = () => $("faResult");
  function show(html) { const r = result(); r.hidden = false; r.innerHTML = html; st.shown = { kind: "other" }; foldable(r); return r; }
  /* Every card with a title folds at its title (click, Enter or space); cards start open. The analysis keeps the folded ones folded when it is shown again. */
  const cardKey = (title) => title.closest("section.card").id || title.textContent;
  function foldable(box) {
    for (const t of box.querySelectorAll("section.card > h2:first-child, section.card > h3:first-child, section.card > .card-head > h2")) {
      const card = t.closest("section.card");
      t.classList.add("card-title"); t.tabIndex = 0; t.setAttribute("role", "button"); t.title = "Collapse or expand";
      t.setAttribute("aria-expanded", String(!card.classList.contains("folded")));
    }
  }
  function fold(title, on) { title.closest("section.card").classList.toggle("folded", on); title.setAttribute("aria-expanded", String(!on)); }
  function onFold(e) {
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    const t = e.target.closest(".card-title");
    if (!t || e.target.closest("a, button, input, select")) return;
    if (e.type === "keydown") e.preventDefault();
    const on = !t.closest("section.card").classList.contains("folded");
    fold(t, on);
    if (st.shown.kind === "analysis" && t.closest("#view-index")) st.folded[on ? "add" : "delete"](cardKey(t));
  }
  const loading = (text) => show(`<div class="loading"><p id="faProgressText">${E(text)}</p><progress id="faProgress"></progress></div>`);
  const fail = (title, err) => { console.error(err); show(`<div class="fail"><b>${E(title)}</b><br>${E((err && err.message) || String(err))}</div>`); };
  function progress(label) {
    return (s) => {
      const p = $("faProgress"); if (!p) return;
      p.max = s.started; p.value = s.done;
      $("faProgressText").textContent = `${label}: ${s.done} of ${s.started}`;
    };
  }
  function setBusy(b) {
    st.busy = b; updateUi();
    if (!b && onVariables(st.hub) && st.shownFor !== `variables:${st.hub.org}`) showVariablesStart(); // the Variables page was opened during another load
  }

  async function analyse(params, origin = null, retried = false) {
    setBusy(true);
    loading("Loading from Flow…");
    try {
      if (!(await ensureSignIn())) throw new Error("No Hub sign-in.");
      const loader = window.NovacuraTree.createLoader(params.org, progress("Loading from Flow"), { versions: true });
      if (params.scope === "org") { // organisation: hierarchy only, each package or application can be analysed from it
        const packages = await loader.orgOverview();
        st.root = null; st.rows = []; st.fromOrg = { org: params.org, packages };
        st.shownFor = `org:${params.org}`;
        await showOrg();
        return;
      }
      st.root = params.item ? await loader.itemTree(params.item, params.package, { opens: true }) : await loader.packageTree(params.package, null, { opens: true });
      st.mode = params.item ? "item" : "package";
      st.resultName = st.root.name;
      st.shownFor = origin || (params.item ? `item:${params.item}` : `package:${params.package}`);
      if (!origin) st.fromOrg = null;
      st.drillScope = origin ? (params.item ? { kind: "item", org: params.org, item: params.item, package: params.package } : { kind: "package", org: params.org, package: params.package }) : null;
      st.orgForResult = params.org;
      renderAnalysis();
    } catch (err) {
      if (err.status === 401 && !retried && (await ensureSignIn(true))) { setBusy(false); return analyse(params, origin, true); }
      fail("Could not analyse.", err);
    } finally {
      setBusy(false);
    }
  }

  /* On demand: load every flow of the organisation, analyse it and show the projections and IFS Cloud calls under the hierarchy. */
  async function scanOrgProjections(btn, retried = false) {
    if (st.busy || !st.fromOrg) return;
    const org = st.fromOrg.org, box = btn.closest("#org-projections").querySelector(".org-proj-result");
    setBusy(true); btn.disabled = true;
    box.innerHTML = '<div class="loading"><p id="faProgressText">Loading from Flow…</p><progress id="faProgress"></progress></div>';
    try {
      if (!(await ensureSignIn())) throw new Error("No Hub sign-in.");
      const c = { kind: "org", org }, key = scopeKey(c);
      if (!st.searchCache || st.searchCache.key !== key || Date.now() - st.searchCache.at > SEARCH_CACHE_MS) {
        const loader = window.NovacuraTree.createLoader(org, progress("Loading the flows from Flow"));
        st.searchCache = { key, at: Date.now(), ...(await searchRoot(c, loader)) };
      }
      const tree = JSON.parse(JSON.stringify(st.searchCache.root, (k, v) => (k === "parent" || k === "metrics" ? undefined : v)));
      await window.NovacuraTree.createLoader(org, progress("Loading the module versions from Flow")).moduleVersions(tree);
      const res = A.analyzeTree(tree, { ignoreSys: $("faIgnoreSys").checked });
      Object.defineProperty(tree, "_res", { value: res, enumerable: false });
      st.tree = tree; st.rows = A.apiFunctionRows(res.unique, res.nodes); st.resultName = `${tree.name} (organisation)`; st.mode = "package";
      box.innerHTML = P.renderOrgScan(res);
      foldable(box);
      P.initCards(box);
    } catch (err) {
      if (err.status === 401 && !retried && (await ensureSignIn(true))) { setBusy(false); btn.disabled = false; return scanOrgProjections(btn, true); }
      console.error(err); box.innerHTML = `<div class="fail"><b>Could not scan.</b><br>${E((err && err.message) || String(err))}</div>`;
    } finally { setBusy(false); btn.disabled = false; }
  }

  // ---------------- flow variables (the Hub's Variables page): where each one is used ----------------
  /* What was found is kept per organisation and asset version (chrome.storage.local), so a new check only reads changed flows. */
  const variableStore = (org) => { const key = `faFlowVariables:${org}`; return { get: async () => (await chrome.storage.local.get(key))[key], set: (v) => chrome.storage.local.set({ [key]: v }) }; };
  function showVariablesStart() { // nothing is listed before the check
    st.root = null; st.rows = []; st.drillScope = null;
    show('<p class="muted">Click “Analyse flow variables” to see each variable on this page with the applications that use it.</p>');
    st.shownFor = `variables:${st.hub.org}`;
  }
  /** Checks every flow variable of the Variables page that is open now. */
  async function checkVariables(fresh = false, retried = false) {
    if (st.busy) return;
    await refreshState(false); // the page may have changed since the last look
    if (st.busy || !onVariables(st.hub)) return;
    const org = st.hub.org;
    setBusy(true); loading("Loading from Flow…"); st.shownFor = `variables:${org}`;
    st.root = null; st.rows = []; st.drillScope = null;
    try {
      if (!(await ensureSignIn())) throw new Error("No Hub sign-in.");
      const loader = window.NovacuraTree.createLoader(org, progress("Analysing the flows"));
      const [list, res] = await Promise.all([H.getFlowVariables(org), U.scan(loader, variableStore(org), { fresh })]);
      S.initSearch(show(U.renderVariables(list.sort((a, b) => a.name.localeCompare(b.name)), res)));
    } catch (err) {
      if (err.status === 401 && !retried && (await ensureSignIn(true))) { setBusy(false); return checkVariables(false, true); } // what was read before the sign-in expired is kept
      fail("Could not analyse the flow variables.", err);
    } finally {
      setBusy(false);
      if (!onVariables(st.hub) || st.hub.org !== org) { st.shownFor = ""; show(""); showContext(); } // the Hub tab moved on during the check
    }
  }

  /* A name in the result opens that flow's analysis; the way back shows the result as it was left (opened variables, filter, scroll position). */
  const BACK_TO_VARIABLES = '<a href="#" data-show-variables>← Flow variables</a> · ';
  async function analyseFromVariables(item, pkg) {
    if (st.busy || !st.orgId) return;
    const filter = $("faResult").querySelector("#search-results .filter");
    st.variablesView = { html: $("faResult").innerHTML, filter: filter ? filter.value : "", scroll: window.scrollY };
    await analyse({ org: st.orgId, item, package: pkg || undefined }, `variables:${st.orgId}`);
    const failed = $("faResult").querySelector(":scope > .fail");
    if (failed) failed.insertAdjacentHTML("beforebegin", `<p class="results-for">${BACK_TO_VARIABLES}</p>`);
    window.scrollTo(0, 0);
  }
  function backToVariables() {
    const v = st.variablesView; if (!v || st.busy) return;
    st.root = null; st.rows = []; st.drillScope = null; st.variablesView = null;
    const out = show(v.html), filter = out.querySelector("#search-results .filter");
    S.initSearch(out);
    if (filter && v.filter) { filter.value = v.filter; filter.dispatchEvent(new Event("input")); }
    updateUi();
    window.scrollTo(0, v.scroll);
  }

  async function showOrg() {
    st.root = null; st.rows = []; st.drillScope = null;
    const r = show(P.renderOrgTree(await orgName(st.fromOrg.org), st.fromOrg.packages));
    st.shown = { kind: "org" };
    P.initTreeFilters(r);
  }

  /* The entities part at the bottom of the results: the list is there without an IFS instance; choosing one reads each entity's
     Active state (EC_STATUS, read-only) and offers Activate for the ones that are off (EC_SET, one entity per click, confirmed). */
  window.faWireEntities = wireEntities; // also used by the test harness
  function wireEntities(out) {
    const sec = out.querySelector("#fa-entities");
    if (!sec) return;
    const names = [...sec.querySelectorAll(".ent-row")].map((r) => r.dataset.ent);
    const hint = sec.querySelector(".ent-hint"), check = sec.querySelector("[data-ent-check]");
    const say = (t) => { hint.textContent = t || ""; hint.hidden = !t; };
    const select = document.createElement("select");
    select.append(new Option("Choose an IFS instance…", ""));
    sec.querySelector(".ent-pick").append(select);
    send({ type: "LIST_INSTANCES" }).then((r) => {
      if (!r.ok) return say(r.error);
      if (!r.instances.length) return say("No IFS instances yet — add one in Settings to check and activate entities.");
      for (const i of r.instances.slice().sort((x, y) => x.name.localeCompare(y.name))) select.append(new Option(i.name, i.baseUrl));
    });
    const states = new Map();
    const paint = () => {
      const offOnly = sec.querySelector("[data-ent-off]").checked;
      for (const row of sec.querySelectorAll(".ent-row")) {
        const state = states.get(row.dataset.ent), el = row.querySelector(".ent-state"), btn = row.querySelector("[data-ent-activate]");
        el.textContent = state ? ({ enabled: "activated", disabled: "not activated", missing: "not found in IFS" })[state] : "not checked";
        el.className = `ent-state ${state === "disabled" ? "ent-off" : state === "enabled" ? "ent-on" : "muted"}`;
        btn.hidden = state !== "disabled";
        row.hidden = offOnly && state !== "disabled";
      }
    };
    select.addEventListener("change", () => { check.disabled = !select.value; states.clear(); paint(); say(""); });
    sec.querySelector("[data-ent-off]").addEventListener("change", paint);
    check.addEventListener("click", async () => {
      check.disabled = true; say("Checking in IFS…");
      try {
        const r = await send({ type: "EC_STATUS", baseUrl: select.value, names });
        if (!r.ok) throw new Error(r.error);
        for (const n of names) states.set(n, window.EntityCheck.stateOf(r.meta[n.toLowerCase()] || null));
        const off = [...states.values()].filter((v) => v === "disabled").length;
        say(`${off} of ${names.length} entities are not activated.`);
        paint();
      } catch (e) { say(e.message); } finally { check.disabled = !select.value; }
    });
    sec.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-ent-activate]");
      if (!btn) return;
      const name = btn.closest(".ent-row").dataset.ent;
      if (btn.dataset.sure !== "1") { // second click confirms
        btn.dataset.sure = "1"; btn.textContent = `Activate ${name} in IFS?`;
        setTimeout(() => { if (btn.isConnected) { btn.dataset.sure = ""; btn.textContent = "Activate"; } }, 5000);
        return;
      }
      btn.disabled = true; btn.textContent = "Working…";
      const r = await send({ type: "EC_SET", baseUrl: select.value, projection: name, active: true, roles: [] });
      btn.disabled = false; btn.dataset.sure = ""; btn.textContent = "Activate";
      if (r.ok) { states.set(name, window.EntityCheck.stateOf(r.row)); say(`${name} is now ${states.get(name) === "enabled" ? "activated" : "still " + states.get(name)}.`); }
      else say(`${name}: ${r.error}`);
      paint();
    });
  }

  /** Analyse the loaded tree (again when the _SYS option changes) and show it. */
  function renderAnalysis() {
    if (!st.root) return;
    st.tree = JSON.parse(JSON.stringify(st.root, (k, v) => (k === "parent" || k === "metrics" ? undefined : v)));
    const res = A.analyzeTree(st.tree, { ignoreSys: $("faIgnoreSys").checked });
    Object.defineProperty(st.tree, "_res", { value: res, enumerable: false, configurable: true });
    st.rows = A.apiFunctionRows(res.unique, res.nodes);
    const backToOrg = st.fromOrg && st.shownFor === `org:${st.fromOrg.org}` ? '<a href="#" data-show-org>← Organisation</a> · ' : st.variablesView && String(st.shownFor).startsWith("variables:") ? BACK_TO_VARIABLES : "";
    const out = show(`<p class="results-for">${backToOrg}Results for <b>${E(st.resultName)}</b> · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</p>` + P.renderPanel(st.tree, res, st.mode));
    st.shown = { kind: "analysis" };
    if (st.mode === "item" && st.tree.children[0] && st.tree.children[0].def) out.querySelector("#view-index").insertAdjacentHTML("beforeend", exportCard(st.tree.children[0].def));
    foldable(out); // also the export card
    out.querySelectorAll("#view-index .card-title").forEach((t) => { if (st.folded.has(cardKey(t))) fold(t, true); });
    P.initPanel(out);
    wireEntities(out);
  }

  // ---------------- export a flow with its assets as a zip of JSON files ----------------
  const exportCard = (def) => '<section class="card" id="export"><h2>Export</h2>' +
    `<p class="muted">Download this flow (v${E(def.lastCommittedVersionNumber ?? "?")}${def.hasChanges ? " + unsaved changes" : ""}) with its components, modules and other assets as a zip of JSON and FlowScript files, in the same folder layout as the analysis script reads.</p>` +
    '<button type="button" class="btn-primary small" data-export-zip="current">Download .zip</button></section>';
  function downloadTree(top, info, label) {
    const files = window.NovacuraFlowExport.filesFromTree(top, info);
    download(`${window.NovacuraFlowExport.safe(top.name)}_${label}.zip`, X.zip(files), "application/zip");
  }
  /** The flow as it is now: the tree loaded for the analysis, or loaded again. */
  async function exportCurrent(c, button) {
    const old = button && button.textContent;
    if (button) { button.disabled = true; button.textContent = "Loading…"; }
    try {
      let top = st.mode === "item" && st.root && st.root.children[0] && st.root.children[0].id === c.item ? st.root.children[0] : null;
      if (!top) top = (await window.NovacuraTree.createLoader(c.org).itemTree(c.item)).children[0];
      downloadTree(top, { version: top.def.lastCommittedVersionNumber ?? null, versionId: top.def.headVersionId, unsavedChanges: !!top.def.hasChanges }, `v${top.def.lastCommittedVersionNumber ?? "current"}`);
    } catch (err) { console.error(err); alertIn(button, err); }
    finally { if (button) { button.disabled = false; button.textContent = old; } }
  }
  const alertIn = (button, err) => { if (button) button.insertAdjacentHTML("afterend", `<p class="fail">Could not export: ${E(err.message || String(err))}</p>`); };

  /** An older (committed) version of a flow with the asset versions it used then. Modules are recognised by the flow's module-added events;
      other assets are loaded as committed versions (components). Assets used only indirectly sit under the component that uses them; any not
      reached that way are put under the flow. */
  async function versionTree(c, itemId, versionId) {
    const memo = new Map(), nm = new Map();
    const currentName = async (id) => { if (!nm.has(id)) nm.set(id, H.getItemDefinition(c.org, id).then((d) => d, () => null)); return nm.get(id); };
    const assetList = async (def, id, v) => {
      let list = def.assets && def.assets.length ? def.assets : null;
      if (!list) { const b = await H.getVersionsBatch(c.org, [{ itemId: id, versionId: v }]).catch((e) => { if (e.status === 401) throw e; return null; }); list = (batchEntry(b, v) || {}).assets || []; }
      return list.filter((a) => a && a.assetId).map((a) => ({ id: a.assetId, version: a.assetVersion || a.versionId, indirect: !!a.usedIndirectly }));
    };
    async function flowNode(id, v, hint) {
      const key = `${id}:${v}`;
      if (memo.has(key)) return memo.get(key);
      const p = (async () => {
        const cur = await currentName(id);
        const def = cur && v === cur.headVersionId && !cur.hasChanges ? cur : definitionFrom(await H.getCommittedVersion(c.org, id, v));
        const name = def.name || (cur && cur.name) || hint || shortId(id);
        const modules = new Map();
        (function walk(evs) { for (const e of evs || []) { if (!e) continue; if (e.type === "batch") walk(e.events); if (e.type === "subworkflow-changed" && e.event) walk([e.event]); if (e.type === "module-added" && e.moduleId) modules.set(e.moduleId, e.name); } })(def.data);
        const assets = await assetList(def, id, v);
        return { name, type: String(def.itemType || (cur && cur.itemType) || "component").toLowerCase(), id, version: v, def: { ...def, name }, source: null, assets, modules };
      })();
      memo.set(key, p);
      return p;
    }
    async function assetNode(a, modules, reached) {
      reached.add(a.id);
      try {
        if (modules.has(a.id)) return { name: modules.get(a.id) || shortId(a.id), type: "module", id: a.id, version: a.version, def: null, source: H.moduleSourceFromXml(await H.getModuleXml(c.org, a.id, a.version)), children: [] };
        const n = await flowNode(a.id, a.version);
        return { ...n, children: await Promise.all(n.assets.filter((x) => !x.indirect).map((x) => assetNode(x, n.modules, reached))) };
      } catch (err) {
        if (err.status === 401) throw err;
        return { name: modules.get(a.id) || (await currentName(a.id))?.name || shortId(a.id), type: modules.has(a.id) ? "module" : "asset", id: a.id, version: a.version, def: null, source: null, children: [], error: err.message || String(err) };
      }
    }
    const top = await flowNode(itemId, versionId), reached = new Set();
    const children = await Promise.all(top.assets.filter((x) => !x.indirect).map((x) => assetNode(x, top.modules, reached)));
    for (const a of top.assets.filter((x) => x.indirect)) if (!reached.has(a.id)) children.push(await assetNode(a, top.modules, reached));
    return { ...top, children };
  }
  async function exportVersion(c, versionId, label, button) {
    const old = button && button.textContent;
    if (button) { button.disabled = true; button.textContent = "Loading…"; }
    try {
      const top = await versionTree(c, c.item, versionId);
      downloadTree(top, { version: label, versionId }, label);
    } catch (err) { console.error(err); alertIn(button, err); }
    finally { if (button) { button.disabled = false; button.textContent = old; } }
  }

  // ---------------- version numbers, times and authors ----------------
  /* Version number and time from the versions batch answer (shape not confirmed yet: looks for the entry of that version id, then
     for the entry at the same position). Field names as in the package item list (versionNumber, headVersionNumber, timestamp, lastSavedDate). */
  const NUM_KEYS = ["versionNumber", "headVersionNumber", "number"], TIME_KEYS = ["timestamp", "lastSavedDate", "savedDate", "dateCreated", "created", "createdDate", "date"];
  function versionFields(o) {
    if (!o || typeof o !== "object") return null;
    const k = NUM_KEYS.find((x) => typeof o[x] === "number" || (typeof o[x] === "string" && /^\d+$/.test(o[x])));
    if (!k) return null;
    const t = TIME_KEYS.find((x) => typeof o[x] === "string");
    return { number: Number(o[k]), time: t ? o[t] : null };
  }
  function findVersion(resp, versionId, index) {
    const objs = [];
    (function walk(v) { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") { objs.push(v); Object.values(v).forEach(walk); } })(resp);
    for (const o of objs) {
      if (o.id !== versionId && o.versionId !== versionId && o.headVersionId !== versionId) continue;
      const f = versionFields(o); if (f) return f;
      const inner = []; (function walk(v) { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") { inner.push(v); Object.values(v).forEach(walk); } })(Object.values(o));
      for (const x of inner) { const g = versionFields(x); if (g) return g; }
    }
    return Array.isArray(resp) && index != null && index >= 0 && resp.length === st.lastBatchSize ? versionFields(resp[index]) : null; // same order as asked
  }
  /** Who saved a version: a user id (or {id, name}) under one of these keys. */
  const AUTHOR_KEYS = ["lastSaveAuthor", "lastSaveUserId", "authorId", "author", "committedBy", "createdBy", "userId"];
  function authorOf(o) {
    if (!o || typeof o !== "object") return null;
    for (const k of AUTHOR_KEYS) { const v = o[k]; if (typeof v === "string" && v) return v; if (v && typeof v === "object" && (v.name || v.id)) return v.name ? { name: v.name } : v.id; }
    return null;
  }
  function batchEntry(resp, versionId) {
    let hit = null;
    (function walk(v) { if (hit) return; if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") { if (v.id === versionId || v.versionId === versionId) hit = v; else Object.values(v).forEach(walk); } })(resp);
    return hit;
  }
  /** A user's name: the signed-in user from whoAmI (confirmed); others from the organisation's user list or the user call the designer makes. */
  const userNames = new Map(), userLists = new Map();
  const orgUsers = (org) => { if (!userLists.has(org)) userLists.set(org, H.getOrgUsers(org).then((x) => (Array.isArray(x) ? x : []), () => [])); return userLists.get(org); };
  function userName(org, who) {
    if (!who) return Promise.resolve(null);
    if (typeof who === "object") return Promise.resolve(who.name || null);
    if (!userNames.has(who)) userNames.set(who, (async () => {
      const list = await orgUsers(org);
      const hit = list.find((u) => u && u.id === who);
      if (hit && hit.name) return hit.name;
      const me = await H.getWhoAmI().catch(() => null);
      if (me && me.userBasicDto && me.userBasicDto.id === who) return me.userBasicDto.name || null;
      const u = await H.getUser(who, org).catch(() => null);
      const pick = (o) => o && typeof o === "object" && (o.name || o.displayName || o.fullName || [o.firstName, o.lastName].filter(Boolean).join(" ") || pick(o.userBasicDto) || pick(o.user));
      return pick(u) || null;
    })());
    return userNames.get(who);
  }
  const initialsOf = (n) => n.split(/\s+/).filter(Boolean).map((w) => w[0]).filter((x, j, a) => j === 0 || j === a.length - 1).join("").toUpperCase();

  // ---------------- compare versions: deployed, unsaved, history ----------------
  /** Current version open: the environments with the version of this flow deployed there; each one can be compared with the current version. */
  async function showDeployed(historyMode = false) {
    const c = flowCtx(); if (!c || c.version) return;
    setBusy(true);
    st.root = null; st.rows = [];
    loading("Loading the deployed and older versions from Flow…");
    try {
      if (!(await ensureSignIn())) throw new Error("No Hub sign-in.");
      const def = await H.getItemDefinition(c.org, c.item);
      const [pkg, envs] = await Promise.all([packageOf(c.org, c.item, def), H.getEnvironments(c.org)]);
      if (!pkg) throw new Error("Could not find the package of this flow.");
      const asked = (envs || []).filter((e) => e.type !== 0 && e.typeName !== "Dev"); // the Hub's deployment page asks for every environment except Development
      const overview = await H.getDeploymentOverview(c.org, pkg.id, asked);
      const rowsOut = (overview.environments || []).slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((env) => {
        let v = null;
        for (const d of env.deployments || []) {
          if (d.productId === c.item) { v = d.productVersionId; break; }
          const a = (d.assets || []).find((x) => x.assetId === c.item); // a component: deployed inside an application
          if (a) { v = a.assetVersion; break; }
        }
        return { env: env.environmentName, versionId: v };
      });
      const want = rowsOut.filter((r) => r.versionId).map((r) => ({ itemId: c.item, versionId: r.versionId }));
      st.lastBatchSize = want.length;
      const batch = want.length ? await H.getVersionsBatch(c.org, want).catch((e) => { if (e.status === 401) throw e; return null; }) : null;
      const items = await Promise.all(rowsOut.map(async (r) => {
        if (!r.versionId) return `<div class="env-row"><b>${E(r.env)}</b><span class="muted">not deployed</span></div>`;
        const info = findVersion(batch, r.versionId, want.findIndex((w) => w.versionId === r.versionId));
        const by = await userName(c.org, authorOf(batchEntry(batch, r.versionId)));
        const no = info && info.number != null ? `v${info.number}` : shortId(r.versionId);
        const when = info && info.time ? D.shortTime(info.time) : "";
        const same = r.versionId === def.headVersionId || r.versionId === def.lastCommittedVersionId;
        return `<div class="env-row"><b>${E(r.env)}</b><span>${E(no)}${when ? ` · ${E(when)}` : ""}${by ? ` <span class="who" title="${E(by)}">${E(initialsOf(by))}</span>` : ""}</span>` +
          (same ? '<span class="muted">same as current</span>' : `<button type="button" class="btn-primary small" data-deployed="${E(r.versionId)}" data-env="${E(r.env)}" data-no="${E(no)}">Compare</button>`) + "</div>";
      }));
      show(`<p class="results-for">Compare versions of <b>${E(def.name || "flow")}</b> · package ${E(pkg.name || "")} · current version v${E(def.lastCommittedVersionNumber ?? "?")}${def.hasChanges ? " + unsaved changes" : ""}</p>` +
        (def.hasChanges && def.lastCommittedVersionId ? `<section class="card" id="unsaved"><h2>Unsaved changes</h2><p class="muted">This flow has changes that are not committed yet. See what changed since the last committed version, v${E(def.lastCommittedVersionNumber ?? "?")}.</p>` +
          `<div class="env-row"><b>v${E(def.lastCommittedVersionNumber ?? "?")} → unsaved</b><button type="button" class="btn-primary small" data-unsaved="${E(def.lastCommittedVersionId)}" data-no="v${E(def.lastCommittedVersionNumber ?? "?")}">Compare</button></div></section>` : "") +
        `<section class="card" id="deployed"><h2>Deployed versions</h2><p class="muted">Pick an environment to see what changed since its deployed version, including changes inside the assets.</p>` +
        (items.length ? items.join("") : '<p class="muted">No environments found.</p>') + "</section>" +
        `<section class="card" id="history"><h2>Older versions</h2><p class="muted">Or pick any committed version to see what changed since then.</p><div id="history-slot"></div></section>`);
      st.shownFor = `deployed:${c.item}`;
      st.deployedDef = def;
      await fillHistory(c, def, historyMode);
    } catch (err) {
      fail("Could not load the deployments.", err);
    } finally {
      setBusy(false);
    }
  }

  /** The committed-version answer: a definition with a data list, possibly wrapped in another object. */
  function definitionFrom(resp) {
    if (Array.isArray(resp)) return { data: resp };
    const seen = [resp];
    while (seen.length) {
      const v = seen.shift();
      if (v && typeof v === "object") { if (Array.isArray(v.data)) return v; seen.push(...Object.values(v).filter((x) => x && typeof x === "object" && !Array.isArray(x))); }
    }
    throw new Error(`The older version came back in a shape the panel does not know yet (fields: ${Object.keys(resp || {}).join(", ") || "none"}).`);
  }

  /** versionId: the other version (older one open in the Designer, or the one deployed to an environment or picked from the history); heading: card title. */
  async function compareVersions(versionId = st.versionId, heading = "Changes since this version", retried = false) {
    const base = flowCtx(), c = base && { ...base, version: versionId }; if (!c || !c.version) return;
    setBusy(true);
    st.root = null; st.rows = [];
    loading("Loading both versions from Flow…");
    try {
      if (!(await ensureSignIn())) throw new Error("No Hub sign-in.");
      const [olderResp, current] = await Promise.all([H.getCommittedVersion(c.org, c.item, c.version), H.getItemDefinition(c.org, c.item)]);
      const older = definitionFrom(olderResp), r = D.diffFlows(older, current);
      // the flow's two versions first: their numbers, times and authors, and the older version's asset list if its definition has none
      const own = [{ itemId: c.item, versionId: c.version }, { itemId: c.item, versionId: current.headVersionId }];
      st.lastBatchSize = own.length;
      const batch = await H.getVersionsBatch(c.org, own).catch((e) => { if (e.status === 401) throw e; return null; });
      const vinfo = (id, v) => (v ? findVersion(batch, v, own.findIndex((p) => p.itemId === id && p.versionId === v)) : null);
      const assetMap = (list) => new Map((list || []).filter((x) => x && x.assetId).map((x) => [x.assetId, x.assetVersion || x.versionId]));
      const oldA = assetMap(older.assets && older.assets.length ? older.assets : (batchEntry(batch, c.version) || {}).assets);
      const newA = assetMap(current.assets && current.assets.length ? current.assets : (batchEntry(batch, current.headVersionId) || {}).assets);
      const moduleNames = new Map();
      for (const d of [older, current]) (function walk(evs) { for (const e of evs || []) { if (!e) continue; if (e.type === "batch") walk(e.events); if (e.type === "module-added" && e.moduleId) moduleNames.set(e.moduleId, e.name); } })(d.data);
      const ids = [...new Set([...oldA.keys(), ...newA.keys()])].filter((id) => oldA.get(id) !== newA.get(id));
      const assetPairs = [];
      for (const id of ids) for (const v of [oldA.get(id), newA.get(id)]) if (v) assetPairs.push({ itemId: id, versionId: v });
      const assetBatch = assetPairs.length ? await H.getVersionsBatch(c.org, assetPairs).catch((e) => { if (e.status === 401) throw e; return null; }) : null;
      const anum = (v) => (v ? findVersion(assetBatch, v, null)?.number : undefined);
      const EMPTY = { data: [] };
      const assets = await Promise.all(ids.map(async (id) => {
        const oldV = oldA.get(id), newV = newA.get(id), a = { id, name: moduleNames.get(id) || shortId(id), type: moduleNames.has(id) ? "module" : null,
          change: !oldV ? "added" : !newV ? "removed" : "changed", oldNo: anum(oldV), newNo: anum(newV) };
        // who committed each asset version and when (versions batch: timestamp, createdBy)
        const who = async (v) => (v ? userName(c.org, authorOf(batchEntry(assetBatch, v))).catch(() => null) : null);
        [a.oldBy, a.newBy] = await Promise.all([who(oldV), who(newV)]);
        a.oldTime = oldV ? findVersion(assetBatch, oldV, null)?.time : null; a.newTime = newV ? findVersion(assetBatch, newV, null)?.time : null;
        try {
          let comp = null;
          if (!moduleNames.has(id)) { comp = await H.getItemDefinition(c.org, id).catch((e) => { if (e.status === 401) throw e; return null; }); }
          if (comp) { a.name = comp.name || a.name; a.type = String(comp.itemType || "component").toLowerCase(); } else a.type = "module";
          // what changed inside the asset (an added asset counts as all new, a removed one as all gone); shown when the asset is clicked
          if (a.type === "module") {
            const src = async (v) => (v ? H.moduleSourceFromXml(await H.getModuleXml(c.org, id, v)) : "");
            const [x, y] = await Promise.all([src(oldV), src(newV)]);
            const ops = D.lineDiff(x, y);
            a.changes = ops.filter((o) => o[0] !== " ").length; a.unit = "lines"; a.detail = D.linesHtml(ops);
          } else {
            const load = async (v) => (!v ? EMPTY : comp && v === comp.headVersionId ? comp : definitionFrom(await H.getCommittedVersion(c.org, id, v)));
            const [x, y] = await Promise.all([load(oldV), load(newV)]);
            const sub = D.diffFlows(x, y);
            a.changes = sub.total; a.detail = D.renderDiff(sub, { nested: true });
          }
        } catch (err) { if (err.status === 401) throw err; a.error = err.message || String(err); }
        return a;
      }));
      assets.sort((x, y) => x.name.localeCompare(y.name));
      const side = (v, f, author) => ({ number: f?.number, time: f?.time, label: shortId(v), author });
      // current side: the designer definition has the last committed number, time and saving user (confirmed fields)
      const olderInfo = vinfo(c.item, c.version) || versionFields(olderResp);
      const newerInfo = vinfo(c.item, current.headVersionId) || (current.lastCommittedVersionNumber != null
        ? { number: current.lastCommittedVersionNumber, time: current.hasChanges ? current.lastSavedAt : current.lastCommittedAt || current.lastSavedAt } : null);
      const [olderBy, newerBy] = await Promise.all([userName(c.org, authorOf(batchEntry(batch, c.version)) || authorOf(olderResp) || authorOf(older)), userName(c.org, current.lastSaveAuthor)]);
      const oldLabel = olderInfo && olderInfo.number != null ? `v${olderInfo.number}` : shortId(c.version), newLabel = current.lastCommittedVersionNumber != null ? `v${current.lastCommittedVersionNumber}` : "current";
      const exportBar = `<div class="actions export-bar"><button type="button" data-export-version="${E(c.version)}" data-label="${E(oldLabel)}" title="This version with the components, modules and other assets it used then, as a zip of JSON files">Export ${E(oldLabel)} (.zip)</button>` +
        `<button type="button" data-export-zip="current" title="The current version with its components, modules and other assets, as a zip of JSON files">Export current ${E(newLabel)} (.zip)</button></div>`;
      show(`<p class="results-for">${st.compareBack}Compare <b>${E(current.name || "flow")}</b></p><div id="view-index" class="view"><section class="card" id="compare"><h2>${E(heading)}</h2>${exportBar}<div id="compare-out">` +
        D.renderDiff(r, { older: side(c.version, olderInfo, olderBy), newer: current.hasChanges ? { time: current.lastSavedAt, label: "unsaved changes", author: newerBy } : side(current.headVersionId, newerInfo, newerBy), assets }) + "</div></section></div>");
      st.shownFor = `compare:${c.item}:${c.version}`;
    } catch (err) {
      if (err.status === 401 && !retried && (await ensureSignIn(true))) { setBusy(false); return compareVersions(versionId, heading, true); }
      fail("Could not compare.", err);
    } finally {
      setBusy(false);
    }
  }

  /** Older versions (version history), shown under the deployed versions on the Compare versions page.
      more: true = load the next page; "back" = show what was loaded before (same flow), else start again. */
  const versionIdOf = (v) => v && (v.versionId || v.id);
  async function fillHistory(c, def, more = false) {
    const slot = $("history-slot"); if (!slot) return;
    const btn = slot.querySelector("[data-history-more]"); if (btn) btn.disabled = true;
    if (!more || !slot.innerHTML) slot.innerHTML = '<p class="muted">Loading the version history…</p>';
    try {
      if (!more || !st.historyState || st.historyState.item !== c.item) st.historyState = { item: c.item, versions: [], next: def.lastCommittedVersionId || def.headVersionId };
      const hs = st.historyState;
      if (hs.next && (more !== "back" || !hs.versions.length)) {
        const page = await H.getVersionHistory(c.org, c.item, hs.next);
        const list = Array.isArray(page) ? page : (page && (page.data || page.versions || page.items)) || [];
        const known = new Set(hs.versions.map(versionIdOf));
        hs.versions.push(...list.filter((v) => versionIdOf(v) && !known.has(versionIdOf(v))));
        hs.next = (page && !Array.isArray(page) && page.nextVersionId) || null;
      }
      const cur = new Set([def.headVersionId, def.lastCommittedVersionId].filter(Boolean));
      const items = await Promise.all(hs.versions.map(async (v) => {
        const id = versionIdOf(v), f = versionFields(v);
        const no = f && f.number != null ? `v${f.number}` : shortId(id);
        const when = f && f.time ? D.shortTime(f.time) : "";
        const by = await userName(c.org, authorOf(v)).catch(() => null);
        const initials = by ? ` <span class="who" title="${E(by)}">${E(initialsOf(by))}</span>` : "";
        const same = cur.has(id) && !def.hasChanges;
        return `<div class="ver-row"><b>${E(no)}</b><span>${E(when)}${initials}</span>` +
          (same ? '<span class="muted">same as current</span>' : `<button type="button" class="btn-primary small" data-history="${E(id)}" data-no="${E(no)}">Compare</button>`) +
          (v.comment ? `<span class="cm">${E(v.comment)}</span>` : "") + "</div>";
      }));
      if (!$("history-slot")) return; // the page changed meanwhile
      slot.innerHTML = (items.length ? items.join("") : '<p class="muted">No committed versions found.</p>') +
        (hs.next ? '<p><button type="button" class="small" data-history-more>Load older versions</button></p>' : "");
    } catch (err) {
      if (err.status === 401) throw err;
      console.error(err);
      slot.innerHTML = `<p class="fail">Could not load the version history: ${E(err.message || String(err))}</p>`;
    }
  }

  // ---------------- text search (the scope, or the package or app opened from the organisation hierarchy, and everything below it) ----------------
  const searchScope = () => st.drillScope || target();
  const SEARCH_CACHE_MS = 2 * 60 * 1000; // the loaded flows are reused for a new search within 2 minutes
  const scopeKey = (c) => (c.kind === "item" ? `item:${c.org}:${c.item}` : c.kind === "package" ? `package:${c.org}:${c.package}` : `org:${c.org}`);
  async function searchRoot(c, loader) {
    if (c.kind === "item") { const t = await loader.itemTree(c.item, c.package); return { root: t, scope: `${t.name} (flow)` }; }
    if (c.kind === "package") { const t = await loader.packageTree(c.package); return { root: t, scope: `${t.name} (package)` }; }
    const pkgs = [...(await loader.packages())].sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const children = await Promise.all(pkgs.map(async (p) => ({ name: p.name, type: "package", def: null, source: null, id: p.id, children: await loader.packageTree(p.id, p.name).then((t) => t.children) })));
    return { root: { name: await orgName(c.org), type: "root", def: null, source: null, children }, scope: `${await orgName(c.org)} (organisation)` };
  }
  const designerUrl = (org) => (a) => (a.id && (a.type === "application" || a.type === "workflow" || a.type === "component" || a.type === "module")
    ? `https://build.novacura.com/admin/design/designer/organizations/${encodeURIComponent(org)}/items/${encodeURIComponent(a.id)}` : null);
  /** The results for q from the loaded flows (searchCache). */
  function showSearch(q, org) {
    const res = S.searchTree(st.searchCache.root, q, { matchCase: $("faSearchCase").checked, wholeWord: $("faSearchWord").checked });
    const when = new Date(st.searchCache.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const back = st.fromOrg && st.hub && st.hub.kind === "org" && st.fromOrg.org === st.hub.org ? '<a href="#" data-show-org>← Organisation</a> · ' : "";
    const out = show(`<p class="results-for">${back}Searched <b>${E(st.searchCache.scope)}</b> · flows loaded ${E(when)}</p>` + S.renderSearch(res, { scope: st.searchCache.scope, designerUrl: designerUrl(org) }));
    S.initSearch(out);
    st.shown = { kind: "search", q, org };
  }
  async function runSearch(retried = false) {
    const c = searchScope(), q = $("faSearchQ").value.trim();
    if (!c || !q || st.busy) return;
    setBusy(true);
    st.root = null; st.rows = [];
    try {
      const key = scopeKey(c);
      if (!st.searchCache || st.searchCache.key !== key || Date.now() - st.searchCache.at > SEARCH_CACHE_MS) {
        loading("Loading the flows to search from Flow…");
        if (!(await ensureSignIn())) throw new Error("No Hub sign-in.");
        const loader = window.NovacuraTree.createLoader(c.org, progress("Loading the flows to search from Flow"));
        st.searchCache = { key, at: Date.now(), ...(await searchRoot(c, loader)) };
      }
      showSearch(q, c.org);
    } catch (err) {
      if (err.status === 401 && !retried && (await ensureSignIn(true))) { setBusy(false); return runSearch(true); }
      fail("Could not search.", err);
    } finally {
      setBusy(false);
    }
  }

  // ---------------- show a step in the designer (from the extension's panel.js) ----------------
  /* The designer's own step links (its "Copy link" on a step): …/items/{item}?item={stepId}&docPath={sub flow ids joined by "."}; opening one
     scrolls to the step and selects it. With that flow open in the Hub tab, the link is applied in place (pushState + popstate, so the
     designer's router picks it up without reloading); otherwise the flow opens at the step in a new tab. */
  const stepUrl = (org, item, step, path) => {
    const u = new URL(`https://build.novacura.com/admin/design/designer/organizations/${encodeURIComponent(org)}/items/${encodeURIComponent(item)}`);
    if (step) u.searchParams.set("item", step);
    if (step && path) u.searchParams.set("docPath", path);
    return u.toString();
  };
  async function gotoStep(link) {
    const ctx = st.hub, tab = st.tab;
    const org = (ctx && ctx.org) || (st.fromOrg && st.fromOrg.org); if (!org) return;
    const item = link.dataset.gotoItem, step = link.dataset.gotoStep || "", path = link.dataset.gotoPath || "", url = stepUrl(org, item, step, path);
    document.querySelectorAll("#faResult .goto.on").forEach((x) => x.classList.remove("on"));
    if (!(step && tab && ctx && ctx.kind === "item" && ctx.item === item && !ctx.version)) { // another flow (or no step): open it in a new tab
      openWithState(url);
      return;
    }
    link.classList.add("on");
    const tabId = tab.id;
    try { // the designer's own calls first (content/designer-hook.js): scroll to and select the step, no navigation at all
      const [r] = await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", args: [step, path ? path.split(".") : []],
        func: (id, p) => !!(window.__ncFlowAnalysis && window.__ncFlowAnalysis.goto(id, p)) });
      if (r && r.result) { await chrome.tabs.update(tabId, { active: true }); return; }
    } catch (err) { console.error(err); }
    try { // else the step link, applied in place
      await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", args: [url], func: (u) => {
        const cur = new URL(location.href), next = new URL(u);
        cur.searchParams.delete("item"); cur.searchParams.delete("docPath"); cur.searchParams.delete("start");
        for (const [k, v] of next.searchParams) cur.searchParams.set(k, v);
        history.pushState(history.state, "", cur.toString());
        window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
      } });
      await chrome.tabs.update(tabId, { active: true });
    } catch (err) { // no access to the page: load the step link instead
      console.error(err);
      await chrome.tabs.update(tabId, { url });
      return;
    }
    // the designer removes ?item= once it has shown the step; if it is still there after a moment, offer to load the link instead
    setTimeout(async () => {
      const t = await chrome.tabs.get(tabId).catch(() => null);
      let still = false; try { still = t && new URL(t.url).searchParams.get("item") === step; } catch (e) { /* ignore */ }
      if (still && link.isConnected && !link.parentElement.querySelector(".goto-reload")) link.insertAdjacentHTML("afterend",
        ` <a href="#" class="goto-reload" data-reload-url="${E(url)}" title="Reload the designer at this step">Didn't move? Reload at this step</a>`);
    }, 2500);
  }

  // ---------------- carry the panel to a new tab (from the extension's panel.js) ----------------
  /* A flow opened from the panel opens in a new tab; the panel's state goes with it (chrome.storage.session, "carry:<tab id>"): the loaded
     analysis or search (re-shown from the same data, no Hub calls), the search text and options, filters and scroll position.
     The new tab's panel picks it up when it opens (straight away where the browser allows it, else on the toolbar button). */
  function snapshot() {
    const out = $("faResult");
    const inputs = [...out.querySelectorAll("input")].map((i) => (i.type === "checkbox" ? i.checked : i.value));
    const base = { kind: st.shown.kind, scroll: window.scrollY, inputs, fromOrg: st.fromOrg, drillScope: st.drillScope,
      q: $("faSearchQ").value, matchCase: $("faSearchCase").checked, wholeWord: $("faSearchWord").checked, at: Date.now() };
    if (st.shown.kind === "analysis" && st.root) return { ...base, root: st.root, mode: st.mode, resultName: st.resultName, shownFor: st.shownFor };
    if (st.shown.kind === "search" && st.searchCache) return { ...base, searchCache: st.searchCache, searchQ: st.shown.q, org: st.shown.org };
    if (st.shown.kind === "org") return base;
    const copy = out.cloneNode(true); // anything else as it looks (its buttons work on the flow they were made for, so they are left out)
    copy.querySelectorAll("button, [data-deployed], [data-history], [data-history-more], [data-show-deployed], [data-export-version], [data-export-zip]").forEach((b) => b.remove());
    return { ...base, kind: "html", html: copy.innerHTML };
  }
  /* The Hub keeps its Microsoft sign-in in the tab's own session storage, so a new tab would ask to sign in again. The new tab first opens a
     small static file of the Hub (same site, no sign-in), gets a copy of the Hub tab's session storage, then goes on to the flow, signed in. */
  const SEED_URL = "https://build.novacura.com/admin/design/assets/appsettings.json";
  const readHubSession = (tabId) => chrome.scripting.executeScript({ target: { tabId }, func: () => JSON.stringify(Object.entries(sessionStorage)) })
    .then((r) => r && r[0] && r[0].result, () => null);
  function whenLoaded(tabId) {
    return new Promise((resolve) => {
      const done = () => { chrome.tabs.onUpdated.removeListener(on); clearTimeout(timer); resolve(); };
      const on = (id, change) => { if (id === tabId && change.status === "complete") done(); };
      const timer = setTimeout(done, 15000);
      chrome.tabs.onUpdated.addListener(on);
      chrome.tabs.get(tabId).then((t) => { if (t.status === "complete" && t.url && t.url.startsWith(SEED_URL)) done(); }, () => {});
    });
  }
  async function openSignedIn(t, url, seeding) {
    const seed = await seeding;
    try {
      if (!seed) throw new Error("no session to copy");
      await whenLoaded(t.id);
      await chrome.scripting.executeScript({ target: { tabId: t.id }, args: [seed, url], func: (s, u) => {
        for (const [k, v] of JSON.parse(s)) { try { sessionStorage.setItem(k, v); } catch (e) { /* full */ } }
        location.replace(u);
      } });
    } catch (e) { await chrome.tabs.update(t.id, { url }).catch(() => {}); } // without a copy: open it as it is (the Hub asks to sign in)
  }
  async function openWithState(url) {
    const tab = st.tab, fromHub = tab && hubContext(tab.url || "");
    const seeding = fromHub ? readHubSession(tab.id) : Promise.resolve(null);
    const opening = chrome.tabs.create({ url: fromHub ? SEED_URL : url, index: tab ? tab.index + 1 : undefined });
    const snap = snapshot();
    const t = await opening;
    if (fromHub) openSignedIn(t, url, seeding);
    const key = `carry:${t.id}`;
    try { await chrome.storage.session.set({ [key]: snap }); }
    catch (e) { // too large to keep (a big tree): keep the page as it looks instead
      const { root: r, searchCache: sc, ...light } = snap;
      await chrome.storage.session.set({ [key]: { ...light, kind: "html", html: $("faResult").innerHTML } }).catch(() => {});
    }
    try { await chrome.sidePanel.setOptions({ tabId: t.id, path: "sidepanel.html", enabled: true }); await chrome.sidePanel.open({ tabId: t.id }); }
    catch (e) { /* the browser only opens a panel from a click; the toolbar button in the new tab opens it with the same state */ }
  }
  async function restoreCarried() {
    const tab = st.tab;
    if (!tab) return false;
    const key = `carry:${tab.id}`, o = (await chrome.storage.session.get(key))[key];
    if (!o || Date.now() - o.at > 24 * 3600 * 1000) return false;
    await chrome.storage.session.remove(key);
    $("faSearchQ").value = o.q || ""; $("faSearchCase").checked = !!o.matchCase; $("faSearchWord").checked = !!o.wholeWord;
    st.fromOrg = o.fromOrg || null; st.drillScope = o.drillScope || null;
    if (o.kind === "analysis" && o.root) { st.root = o.root; st.mode = o.mode; st.resultName = o.resultName; st.shownFor = o.shownFor; renderAnalysis(); }
    else if (o.kind === "search" && o.searchCache) { st.searchCache = o.searchCache; showSearch(o.searchQ, o.org); }
    else if (o.kind === "org" && st.fromOrg) { st.shownFor = `org:${st.fromOrg.org}`; await showOrg(); }
    else if (o.html) { show(o.html); S.initSearch($("faResult")); }
    const inputs = [...$("faResult").querySelectorAll("input")];
    if (o.inputs && inputs.length === o.inputs.length) inputs.forEach((i, n) => {
      if (i.type === "checkbox") { if (i.checked !== o.inputs[n]) { i.checked = o.inputs[n]; i.dispatchEvent(new Event("change", { bubbles: true })); } }
      else if (i.type !== "file" && o.inputs[n]) { i.value = o.inputs[n]; i.dispatchEvent(new Event("input", { bubbles: true })); }
    });
    setTimeout(() => window.scrollTo(0, o.scroll || 0), 50);
    return true;
  }

  /** "Open" links: not for the flow that is already open in the Designer tab. */
  function updateOpenLinks() {
    const open = flowCtx() && !st.versionId ? st.itemId : null;
    document.querySelectorAll("#faResult .open-link").forEach((a) => { a.hidden = !!open && a.dataset.gotoItem === open; });
  }
  new MutationObserver(updateOpenLinks).observe($("faResult"), { childList: true, subtree: true });

  // ---------------- exports ----------------
  /* .xlsx: an Overview sheet with every API function, view and table once (over all applications), then one sheet per application with
     its rows, including the rows of the components it uses. Run as "-" is a script step (no run-as user). */
  const runAsText = (v) => (v === "-" ? "(script step)" : v === "cloud" ? "(IFS Cloud)" : v);
  /* Sheet "Projections": every projection with the packages, flows and functions/sets (and steps) that use it. */
  function projectionSheet() {
    if (!st.tree || !st.tree._res) return [];
    const agg = A.aggregate(st.tree._res.unique, st.tree._res.nodes);
    const pkgOf = new Map(); // flow key -> package name
    for (const c of st.tree.children) if (c.type === "package") (function walk(n) { pkgOf.set(A.flowKey(n), c.name); n.children.forEach(walk); })(c);
    const rows = [];
    for (const v of [...agg.projections.values()].sort((x, y) => x.name.localeCompare(y.name, undefined, { sensitivity: "base" }) || x.module.localeCompare(y.module) || x.version.localeCompare(y.version))) {
      for (const u of [...v.users].sort()) {
        const [name, type] = A.unK(u), fns = v.calls && v.calls.get(u) ? [...v.calls.get(u).fns].map(([fn, steps]) => `${fn} (${[...steps.values()].map((x) => x.label).join(", ")})`).join("; ") : "";
        rows.push([v.name, v.entity ? "entity" : "projection", v.version || "", v.module + (v.notFound.has(u) ? " (not found)" : ""), [...(v.versions.get(u) || [])].join(", "), pkgOf.get(u) || "", name, type, fns]);
      }
    }
    for (const v of [...agg.missing.values()].sort((x, y) => x.name.localeCompare(y.name))) for (const u of [...v.users].sort()) {
      const [name, type] = A.unK(u), c = v.calls.get(u), steps = (list) => [...list].map((x) => x.label).join(", ");
      rows.push(["", "module not found", "", v.name, "", pkgOf.get(u) || "", name, type, [...(c ? [...c.fns].map(([fn, s]) => `${fn} (${steps(s.values())})`) : []), ...(v.opened.has(u) ? [`opened in ${steps(v.opened.get(u))}`] : [])].join("; ")]);
    }
    return rows.length ? [["Projections", ["Projection", "Kind", "IFS version", "Module", "Module version", "Package", "Flow", "Flow type", "Functions / sets (steps)"], rows]] : [];
  }
  function xlsxSheets() {
    const appTypes = ["application", "automation", "workflow", "page", "component"];
    const hasPkg = st.tree.children.some((c) => c.type === "package"); // organisation scan: the apps sit below their package
    const apps = [];
    for (const c of st.tree.children) { if (c.type === "package") c.children.filter((x) => appTypes.includes(x.type)).forEach((x) => apps.push({ node: x, pkg: c.name })); else if (appTypes.includes(c.type)) apps.push({ node: c, pkg: "" }); }
    const used = new Set(), sheetName = (name) => { // Excel: at most 31 characters, no []:*?/\, unique, not "Overview"
      const base = String(name).replace(/[\[\]:*?\/\\]+/g, "_").replace(/^'+|'+$/g, "").trim().slice(0, 31) || "Application";
      let n = base, i = 2;
      while (used.has(n.toLowerCase()) || n.toLowerCase() === "overview") { const suf = ` (${i++})`; n = base.slice(0, 31 - suf.length) + suf; }
      used.add(n.toLowerCase()); return n;
    };
    const objects = new Map(), sheets = []; // Type|Object|Function|module -> {apps, runAs, uses}
    const cloud = st.rows.some((r) => r[2] === "cloud"), mod = (r) => (cloud ? A.moduleCells(r) : []), modHead = cloud ? A.MODULE_HEADERS : [];
    for (const r of st.rows) {
      const k = A.K(r[3], r[4], r[5], ...mod(r));
      if (!objects.has(k)) objects.set(k, { r, apps: new Set(), pkgs: new Set(), runAs: new Set(), uses: 0 });
      const o = objects.get(k); o.runAs.add(runAsText(r[2])); o.uses += r[6]; // each flow's rows once, so shared components count once
    }
    for (const { node: app, pkg } of apps) {
      const keys = new Set();
      (function walk(n) { if (n.ref) return; keys.add(A.K(n.name, n.type)); n.children.forEach(walk); })(app); // not the applications a page only opens
      const appRows = st.rows.filter((r) => keys.has(A.K(r[0], r[1])));
      if (!appRows.length) continue;
      for (const r of appRows) { const o = objects.get(A.K(r[3], r[4], r[5], ...mod(r))); o.apps.add(app.name); if (pkg) o.pkgs.add(pkg); }
      sheets.push([sheetName(app.name), [...(hasPkg ? ["Package"] : []), ...A.API_HEADERS, ...modHead], appRows.map((r) => [...(hasPkg ? [pkg] : []), r[0], r[1], runAsText(r[2]), r[3] + (r[7] ? " (not connected)" : ""), ...r.slice(4, 7), ...mod(r)])]);
    }
    const order = Object.keys(A.OBJECT_TYPES), byText = (x, y) => x.toLowerCase().localeCompare(y.toLowerCase());
    const overview = [...objects.values()].map(({ r, apps: a, pkgs, runAs, uses }) => [r[3], r[4], r[5], ...mod(r), ...(hasPkg ? [[...pkgs].sort(byText).join(", ")] : []), [...a].sort(byText).join(", "), [...runAs].sort(byText).join(", "), uses])
      .sort((x, y) => order.indexOf(x[0]) - order.indexOf(y[0]) || byText(x[1], y[1]) || byText(x[2], y[2]));
    return [["Overview", ["Type", "Object", "Function", ...modHead, ...(hasPkg ? ["Packages"] : []), "Applications", "Run as", "Uses"], overview], ...projectionSheet(), ...sheets];
  }

  function download(name, data, type) {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  // ---------------- wiring ----------------
  function init() {
    $("faIgnoreSys").addEventListener("change", () => { chrome.storage.local.set({ faIgnoreSys: $("faIgnoreSys").checked }); renderAnalysis(); });
    chrome.storage.local.get("faIgnoreSys").then(({ faIgnoreSys }) => { $("faIgnoreSys").checked = faIgnoreSys !== false; }); // on by default
    result().addEventListener("click", onFold);
    result().addEventListener("keydown", onFold);
    $("faAnalyseBtn").addEventListener("click", () => {
      const t = target(); if (!t || st.busy) return;
      if (t.kind === "item") analyse({ org: t.org, item: t.item });
      else if (t.kind === "package") analyse({ org: t.org, package: t.package });
      else if (onVariables(t)) checkVariables();
      else analyse({ org: t.org, scope: "org" });
    });
    chrome.tabs.onUpdated.addListener((id, change) => { if (change.url && st.tab && id === st.tab.id) refreshState(false); }); // follow the Hub at once, not at the next poll
    $("faSearchForm").addEventListener("submit", (e) => { e.preventDefault(); runSearch(); });
    $("faVersionsBtn").addEventListener("click", () => showDeployed());
    $("faOlderBtn").addEventListener("click", () => compareVersions());

    $("faResult").addEventListener("click", (e) => {
      if (e.target.closest("[data-variables-fresh]")) { e.preventDefault(); checkVariables(true); return; }
      if (e.target.closest("[data-show-variables]")) { e.preventDefault(); backToVariables(); return; }
      const vi = e.target.closest("[data-variable-item]");
      if (vi) { e.preventDefault(); analyseFromVariables(vi.dataset.variableItem, vi.dataset.package); return; }
      const go = e.target.closest("[data-goto-item]");
      if (go) { e.preventDefault(); gotoStep(go); return; }
      const rl = e.target.closest("[data-reload-url]");
      if (rl) { e.preventDefault(); if (st.tab) chrome.tabs.update(st.tab.id, { url: rl.dataset.reloadUrl }); rl.remove(); return; }
      const ez = e.target.closest("[data-export-zip]");
      if (ez && flowCtx()) { exportCurrent(flowCtx(), ez); return; }
      if (ez && st.mode === "item" && st.root && st.root.children[0]) { exportCurrent({ org: (st.fromOrg || flowCtx() || { org: st.orgId }).org, item: st.root.children[0].id }, ez); return; }
      const ev = e.target.closest("[data-export-version]");
      if (ev && flowCtx()) { exportVersion(flowCtx(), ev.dataset.exportVersion, ev.dataset.label, ev); return; }
      const back = '<a href="#" data-show-deployed>← Versions</a> · ';
      const dep = e.target.closest("[data-deployed]");
      if (dep) { st.compareBack = back; compareVersions(dep.dataset.deployed, `Changes since ${dep.dataset.env} (${dep.dataset.no})`).finally(() => { st.compareBack = ""; }); return; }
      if (e.target.closest("[data-show-deployed]")) { e.preventDefault(); showDeployed(st.historyState && st.historyState.item === st.itemId ? "back" : false); return; }
      const us = e.target.closest("[data-unsaved]");
      if (us) { st.compareBack = back; compareVersions(us.dataset.unsaved, `Unsaved changes since ${us.dataset.no}`).finally(() => { st.compareBack = ""; }); return; }
      const hv = e.target.closest("[data-history]");
      if (hv) { st.compareBack = back; compareVersions(hv.dataset.history, `Changes since ${hv.dataset.no}`).finally(() => { st.compareBack = ""; }); return; }
      if (e.target.closest("[data-history-more]")) { const c = flowCtx(); if (c && st.deployedDef) fillHistory(c, st.deployedDef, true); return; }
      const op = e.target.closest("[data-org-projections]");
      if (op) { scanOrgProjections(op); return; }
      const run = e.target.closest("[data-run-item],[data-run-package],[data-show-org]");
      if (run) {
        e.preventDefault();
        if (run.dataset.showOrg !== undefined) { showOrg(); return; }
        const org = st.fromOrg.org, origin = `org:${org}`;
        if (run.dataset.runItem) analyse({ org, item: run.dataset.runItem, package: run.dataset.package }, origin);
        else analyse({ org, package: run.dataset.runPackage }, origin);
        return;
      }
      const b = e.target.closest("[data-export]");
      if (!b || !st.rows.length) return;
      const base = `${st.resultName.replace(/[\\/:*?"<>|]+/g, "_").trim() || "analysis"}_apps10_api_functions`;
      if (b.dataset.export === "xlsx") download(`${base}.xlsx`, X.toXlsx(xlsxSheets()), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      else download(`${base}.csv`, X.toCsv([...A.API_HEADERS, ...(st.rows.some((r) => r[2] === "cloud") ? A.MODULE_HEADERS : [])], st.rows.map((r) => [r[0], r[1], runAsText(r[2]), r[3] + (r[7] ? " (not connected)" : ""), ...r.slice(4, 7), ...(st.rows.some((x) => x[2] === "cloud") ? A.moduleCells(r) : [])])), "text/csv");
    });
  }

  window.faOnShow = async function faOnShow() {
    const first = !st.inited;
    if (first) { st.inited = true; init(); }
    await refreshState(true);
    if (first) await restoreCarried();
  };
  window.refreshFlowAnalysisState = () => refreshState(false);
})();
