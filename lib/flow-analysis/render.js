/* Results of the analysis laid out for the narrow side panel. Views (by hash): "" overview, #ifs IFS overview, #issues errors and
 * warnings, #d=<slug> one asset. Overview order: summary chips, APPs10 (views, tables, APIs) with export, phrases and translations,
 * hierarchy (details on click), links to the other views. */
(function (global) {
  "use strict";
  const A = global.NovacuraAnalysis;
  const { K, unK, tagLabel, tagColor, sortTags, OBJECT_TYPES } = A;

  const E = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
  const SHORT = { application: "app", automation: "auto", workflow: "flow", component: "comp", module: "mod", phrasebook: "phrase", page: "page", package: "pkg" };
  const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  const tag = (text, color, cls = "") => `<span class="tag ${cls}"${color ? ` style="background:${color}"` : ""}>${E(text)}</span>`;
  const keyTag = (key) => tag(tagLabel(key), tagColor(key));
  const asset = (name, typ) => `${E(name)} ${tag(SHORT[typ] || typ, null, typ)}`;
  const stepHtml = (name, t) => (t ? `${E(name)} ${keyTag(t)}` : E(name));
  const slug = (node) => `${node.name.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "item"}_${node.type}_${A.hashText(A.nodeKey(node)).slice(0, 6)}`;
  const openLink = (id) => (global.NovacuraSearch ? global.NovacuraSearch.openLink(id) : "");
  const link = (node, text) => `<a href="#d=${encodeURIComponent(slug(node))}">${text}</a>`;
  const back = '<a class="back" href="#">← Back</a>';
  const sortedTagKeys = (counter) => sortTags([...counter.keys()].filter((k) => counter.get(k)));
  const stepTags = (m) => sortedTagKeys(m.tags).map((k) => tag(`${tagLabel(k)} ${m.tags.get(k)}`, tagColor(k))).join("");
  const none = '<p class="muted">None.</p>';
  const notFound = tag("not found", "#c62828"), notUsed = tag("not used", "#c62828");
  const missingNote = (n) => (n.notAdded ? " <small>used in a script, not added to the flow</small>" : n.elsewhere ? ` <small>it is in package ${E(n.elsewhere)}</small>` : n.sameName ? " <small>another module has this name, but the flow is linked to one that is gone</small>" : "");
  const ifsTag = (v) => (v ? " " + tag(`IFS ${v}`, "#6a1b9a") : "");
  const versionTags = (n) => {
    if (n.missing && !n.metrics) return ` ${notFound}${missingNote(n)}`;
    // a module: where it is from when the name is not unique, its version, the IFS version it was made for
    const v = A.moduleVersion(n);
    return (n.missing ? ` ${notFound}${missingNote(n)}` : n.apart ? ` <small>${E(n.apart)}</small>` : "") + (v ? " " + tag(v, "#5f6b7a") : "") + ifsTag(n.metrics && n.metrics.version) +
      (n.versionError ? ` <span class="w" title="${E(n.versionError)}">▲ this version could not be read, analysed as the current one</span>` : "");
  };

  function table(headers, rows, cls = "") {
    if (!rows.length) return none;
    return `<div class="tbl"><table class="${cls}"><thead><tr>${headers.map((h) => `<th>${E(h)}</th>`).join("")}</tr></thead><tbody>` +
      rows.map((r) => (typeof r === "string" ? r : "<tr>" + r.map((c) => (c.startsWith("<td") ? c : `<td>${c}</td>`)).join("") + "</tr>")).join("") + "</tbody></table></div>";
  }
  const num = (n, warn = false) => `<td class="n ${!n ? "zero" : warn ? "warnv" : ""}">${n}</td>`;

  function issueList(issues) { // grouped by (severity, message), errors first, with the steps
    const grouped = new Map();
    for (const i of [...issues].sort((x, y) => A.cmpTuple([x.sev !== "error" ? 1 : 0, x.msg], [y.sev !== "error" ? 1 : 0, y.msg]))) {
      const k = K(i.sev, i.msg);
      if (!grouped.has(k)) grouped.set(k, { steps: [], items: [], count: 0 });
      const g = grouped.get(k);
      g.count += i.count != null ? i.count : 1;
      if (i.items && i.items.length) g.items = i.items;
      else if (i.tag) g.steps.push([i.step, i.tag]);
    }
    if (!grouped.size) return '<p class="muted">No errors or warnings.</p>';
    return [...grouped].map(([k, g]) => {
      const [sev, msg] = unK(k), steps = g.steps.length ? g.steps : g.items;
      const head = `<span class="${sev === "error" ? "e" : "w"}">${sev === "error" ? "✖" : "▲"} ${E(msg)}</span> <small>(${g.items.length ? g.count : g.steps.length || 1})</small>`;
      const lines = steps.map((x) => `<div class="step">${stepHtml(...x)}</div>`).join("");
      return lines ? `<details class="issue"><summary>${head}</summary>${lines}</details>` : `<div class="issue">${head}</div>`;
    }).join("");
  }

  // ---------------- APPs10 ----------------
  /* Rows grouped by flow and run-as user; each row: type tag, object.function, count. data-* attributes drive the filter. */
  function apps10Block(rows, withFlow = true) {
    if (!rows.length) return '<p class="muted">No APPs10 flows (no step on a Database.IFS10 connector).</p>';
    const out = [];
    let flow = null, runAs = null, offShown = false;
    for (const r of rows) {
      const fk = K(r[0], r[1], r[12] || "");
      if (withFlow && fk !== flow) { out.push(`<tr class="grp"><th colspan="3">${asset(r[0], r[1])}${openLink(r[12])}</th></tr>`); flow = fk; runAs = null; offShown = false; }
      if (r[2] !== runAs) { offShown = false; if (r[2] !== "cloud") out.push(`<tr class="sub"><td colspan="3">${r[2] === "cloud" ? "IFS Cloud projections" : r[2] === "-" ? "Script step (no run-as user)" : `Run as <b>${E(r[2])}</b>`}</td></tr>`); runAs = r[2]; }
      if (r[7] && !offShown) { out.push('<tr class="sub off"><td colspan="3">Not connected to the main flow</td></tr>'); offShown = true; }
      const text = `${r[4]}${r[5] ? "." + r[5] : ""}`;
      out.push(`<tr class="row${r[7] ? " off" : ""}"${r[8] ? ' data-entity="1"' : ""} data-type="${E(r[3])}" data-text="${E(`${r[0]} ${r[2]} ${text} ${r[9] || ""} ${r[10] || ""} ${r[11] || ""}${r[8] ? " entity" : ""}`.toLowerCase())}"><td>${tag(r[3], OBJECT_TYPES[r[3]])}</td><td class="obj"><code>${E(r[4])}</code>${r[8] ? " " + tag("entity", "#6a1b9a") : ""}${r[5] ? `<wbr>.<code>${E(r[5])}</code>` : ""}${r[13] && r[3] !== "Not found" ? " " + notFound : ""}${ifsTag(r[9])}${r[10] && (r[10] !== r[4] || r[11]) ? ` <small>${E([r[10] !== r[4] ? r[10] : "", r[11]].filter(Boolean).join(" "))}</small>` : ""}</td>${num(r[6])}</tr>`);
    }
    return `<div class="tbl"><table class="apps10"><thead><tr><th>Type</th><th>Object / function</th><th class="n">Uses</th></tr></thead><tbody>${out.join("")}</tbody></table></div>`;
  }

  const isCloud = (r) => r[2] === "cloud";
  const splitRows = (rows) => [rows.filter((r) => !isCloud(r)), rows.filter(isCloud)]; // APPs10 rows, IFS Cloud rows: two separate tables
  /* Entities the flows use, at the bottom: found without an IFS instance; status and activation come when an instance is chosen (panels/flow-analysis.js wires it). */
  function entitiesSection(a) {
    const list = A.entityList(a);
    if (!list.length) return "";
    return `<section class="card" id="fa-entities"><h2>IFS Cloud: entities</h2><p class="muted">${list.length} entities used. Choose an IFS instance to see which are not activated and to activate them.</p>` +
      '<div class="ent-bar"><span class="ent-pick"></span><button type="button" data-ent-check disabled>Check status</button><label class="chip"><input type="checkbox" data-ent-off> Not activated only</label></div><p class="muted ent-hint" hidden></p>' +
      list.map((e) => `<div class="ent-row" data-ent="${E(e.name)}"><div class="ent-main"><code>${E(e.name)}</code> <span class="ent-state muted">not checked</span> <button type="button" class="ent-act" data-ent-activate hidden>Activate</button></div>` +
        `<div class="muted ent-used">${e.users.slice(0, 4).map((u) => E(u[0])).join(", ")}${e.users.length > 4 ? ` +${e.users.length - 4}` : ""}</div></div>`).join("") + "</section>";
  }

  const exportButtons = '<span class="actions"><button type="button" data-export="xlsx">Export .xlsx</button><button type="button" data-export="csv">Export .csv</button></span>';
  function callsTable(rows) { // the filters and the table
    const types = Object.keys(OBJECT_TYPES).filter((t) => rows.some((r) => r[3] === t));
    return '<div class="calls"><div class="filters"><input type="search" class="filter" placeholder="Filter (name, run as)">' +
        types.map((t) => `<label class="chip"><input type="checkbox" data-type-filter="${t}" checked> ${t}</label>`).join("") +
        (rows.some((r) => r[8]) ? '<label class="chip" title="Only the entities (…/entity/… services)"><input type="checkbox" data-entity-only> Entities only</label>' : "") + "</div>" + apps10Block(rows) + "</div>";
  }
  const apps10Section = (rows) => `<section class="card" id="apps10"><div class="card-head"><h2>APPs10: views, tables and APIs</h2>${exportButtons}</div><p class="muted">${E(A.usageCounts(rows))}</p>${callsTable(rows)}</section>`;
  /* IFS Cloud in one card: per projection (version, flows, functions with their steps) and per flow (kind and number of uses). */
  function cloudSection(rows, a) {
    if (!rows.length && !a.projections.size && !a.unchecked.size) return "";
    const unchecked = [...a.unchecked].map(([u, why]) => [unK(u), why]).sort((x, y) => A.cmpTuple(x[0], y[0]));
    const parts = [(a.projections.size || a.missing.size) && ["projection", "By projection", projectionsList(a)], rows.length && ["flow", "By flow", callsTable(rows)]].filter(Boolean);
    return `<section class="card" id="cloud"><div class="card-head"><h2>IFS Cloud: projections and calls</h2>${rows.length ? exportButtons : ""}</div>` +
      `<p class="muted">${rows.length ? E(A.usageCounts(rows)) : `${A.projectionCount(a)} projection${A.projectionCount(a) === 1 ? "" : "s"}`}</p>` +
      (unchecked.length ? `<details><summary class="w">▲ Could not check if all modules exist in ${unchecked.length} flow${unchecked.length === 1 ? "" : "s"}</summary>${unchecked.map(([x, why]) => `<div class="leaf">${asset(...x)}${openLink(x[2])} <small>${E(why)}</small></div>`).join("")}</details>` : "") +
      (parts.length < 2 ? (parts[0] || ["", "", ""])[2] : `<div class="phr"><div class="tabs">${parts.map(([k, label]) => `<button type="button" data-tab="${k}">${label}</button>`).join("")}</div>${parts.map(([k, , html]) => `<div class="pane" data-pane="${k}">${html}</div>`).join("")}</div>`) + "</section>";
  }

  /* Functions / sets of the projection a flow uses, each with the steps that use it: 'CustomerOrderSet (Get customer order)'. The step opens in the designer.
     Shown inside the expanded projection only. */
  function callLines(entry) {
    if (!entry || !entry.fns.size) return "";
    const info = global.NovacuraSearch ? global.NovacuraSearch.graphInfo(entry.def) : { paths: new Map(), names: new Map() };
    const link = (st) => global.NovacuraSearch
      ? global.NovacuraSearch.stepLink(entry.id, { id: st.id, label: st.label, stepType: st.stepType, path: info.paths.get(st.gid) || [] })
      : E(st.label);
    const sorted = (steps) => steps.sort((x, y) => byText(x.label, y.label)).map(link).join(", ");
    const lines = [...entry.fns].map(([fn, steps]) => ({ fn, on: [...steps.values()].filter((x) => !x.off), off: [...steps.values()].filter((x) => x.off) }));
    const line = (fn, html, off) => `<div class="muted call-line${off ? " off" : ""}"><code>${E(fn)}</code> (${html})</div>`;
    const connected = lines.filter((l) => l.on.length).sort((x, y) => byText(x.fn, y.fn)).map((l) => line(l.fn, sorted(l.on) + (l.off.length ? `; <i>not connected: </i>${sorted(l.off)}` : ""), false));
    const onlyOff = lines.filter((l) => !l.on.length).sort((x, y) => byText(x.fn, y.fn)).map((l) => line(l.fn, `<i>not connected: </i>${sorted(l.off)}`, true));
    return connected.join("") + onlyOff.join(""); // steps not connected to the main flow come last, greyed out
  }

  /* Modules the flows use that are not in their package or the library: first in the list. What they were for (IFS or not) cannot be read. */
  const missingList = (a) => [...a.missing.values()].sort((x, y) => byText(x.name, y.name)).map((v) => `<details class="node" open data-ti="projection" data-name="${E(`${v.name} not found`.toLowerCase())}"><summary><code>${E(v.name)}</code> <small>module</small> ${notFound}${v.calls.size || v.opened.size ? "" : " " + notUsed} <small>(${v.users.size} flows)</small>${missingNote(v)}</summary><div class="node-body">` +
    [...v.users].map((u) => [u, unK(u)]).sort((x, y) => A.cmpTuple(x[1], y[1])).map(([u, x]) => `<div class="leaf" data-ti="${E(x[1])}" data-name="${E(String(x[0]).toLowerCase())}">${asset(...x)}${openLink(x[2])}${callLines(v.calls.get(u))}</div>`).join("") + "</div></details>").join("");

  /* IFS Cloud: the projections the flows use (from their modules), with version and the flows that use each. A projection that comes from
     several modules, or from modules made for different IFS versions, is listed once for each. */
  function projectionsList(a) {
    const list = [...a.projections.values()].sort((x, y) => A.cmpTuple([x.notFound.size ? 0 : 1, x.name, x.module, x.version], [y.notFound.size ? 0 : 1, y.name, y.module, y.version]));
    return '<div class="tf">' + treeFilterBar([], "Filter (projection or flow)") + '<div class="tf-tree">' + missingList(a) +
      list.map((v) => `<details class="node" data-ti="projection" data-name="${E(`${v.name} ${v.module}${v.notFound.size ? " not found" : ""}`.toLowerCase())}"><summary><code>${E(v.name)}</code>${v.module !== v.name ? ` <small>module ${E(v.module)}</small>` : ""}${v.entity ? " " + tag("entity", "#6a1b9a") : ""}${ifsTag(v.version)}${v.notFound.size ? ` ${notFound}${missingNote(v)}` : ""}${v.calls && !v.calls.size && !v.opened ? " " + notUsed : ""} <small>(${v.users.size} flows)</small></summary><div class="node-body">` +
        [...v.users].map((u) => [u, unK(u)]).sort((x, y) => A.cmpTuple(x[1], y[1])).map(([u, x]) => `<div class="leaf" data-ti="${E(x[1])}" data-name="${E(String(x[0]).toLowerCase())}">${asset(...x)}${v.versions.has(u) ? ` <small>uses</small> ${[...v.versions.get(u)].map((n) => tag(n, "#5f6b7a")).join(" ")}` : ""}${v.notFound.has(u) && v.notFound.size < v.users.size ? " " + notFound : ""}${openLink(x[2])}${callLines(v.calls && v.calls.get(u))}</div>`).join("") + "</div></details>").join("") +
      '</div><p class="muted tf-none" hidden>Nothing matches the filter.</p></div>';
  }

  // ---------------- Phrases ----------------
  function phrasesSection(flows) {
    const byFlow = new Map();
    for (const [n, m] of [...flows].reverse()) byFlow.set(K(n.name, n.type), [n, m]);
    const list = [...byFlow.values()].filter(([, m]) => m.phrases.size || m.languages.length || m.hardcoded.length)
      .sort((a, b) => byText(a[0].name.toLowerCase(), b[0].name.toLowerCase()));
    const rows = list.map(([n, m]) => [asset(n.name, n.type) + `<div class="muted">${E(m.languages.join(", ") || "no languages")} · ${m.phrases.size} phrases</div>`,
      num(m.unused.length, true), num(m.missing.length, true), num(m.hardcoded.length, true)]);
    return `<section class="card" id="phrases"><h2>Phrases and translations</h2>` +
      (rows.length ? table(["Flow", "Not used", "No transl.", "Missing"], rows, "phr-table") + '<p class="muted">Missing = user-visible text without a phrase.</p>' : none) + "</section>";
  }

  // ---------------- Tree filter (hierarchy, projections) ----------------
  const TYPE_LABEL = { application: "Applications", automation: "Automations", workflow: "Workflows", component: "Components", module: "Modules", page: "Pages", phrasebook: "Phrase books", package: "Packages" };
  /* Text filter plus, when types are given, one checkbox per item type. The tree below it is filtered by initTreeFilters. */
  function treeFilterBar(types, placeholder = "Filter by name") {
    return `<div class="filters tf-bar"><input type="search" class="filter" placeholder="${E(placeholder)}">` +
      types.map((t) => `<label class="chip"><input type="checkbox" data-tf-type="${E(t)}" checked> ${E(TYPE_LABEL[t] || t)}</label>`).join("") + "</div>";
  }
  /* Modules that are not found are only in the IFS Cloud card, not in the hierarchy. */
  const inHierarchy = (node) => node.children.filter((c) => !c.missing);
  function treeTypes(node, out = new Set()) { if (node.type !== "root") out.add(node.type); inHierarchy(node).forEach((c) => treeTypes(c, out)); return out; }
  const rank = (t) => { const i = Object.keys(TYPE_LABEL).indexOf(t); return i < 0 ? 99 : i; };
  const typeOrder = (list) => [...list].sort((a, b) => rank(a) - rank(b) || byText(a, b));

  /* A tree item shows when its name matches (or an ancestor's does) and its type is ticked, or when any item below it shows.
     While a filter is active, items with a match inside are opened. */
  function initTreeFilters(container) {
    container.querySelectorAll(".tf").forEach((box) => {
      if (box.dataset.tfReady) return;
      box.dataset.tfReady = "1";
      const items = () => [...box.querySelectorAll(":scope > .tf-tree > [data-ti]")];
      const apply = () => {
        const q = box.querySelector(".tf-bar .filter").value.toLowerCase().trim();
        const boxes = [...box.querySelectorAll("[data-tf-type]")];
        const on = new Set(boxes.filter((c) => c.checked).map((c) => c.dataset.tfType));
        const active = q !== "" || boxes.some((c) => !c.checked);
        const typed = (el) => !boxes.length || !boxes.some((c) => c.dataset.tfType === el.dataset.ti) || on.has(el.dataset.ti);
        function visit(el, inherited) {
          const textHit = inherited || !q || el.dataset.name.includes(q);
          const body = el.matches("details") ? el.querySelector(":scope > .node-body") : null;
          let below = false;
          if (body) for (const c of body.querySelectorAll(":scope > [data-ti]")) below = visit(c, textHit && !!q) || below;
          const show = (textHit && typed(el)) || below;
          el.hidden = !show;
          if (body && active && below) el.open = true;
          return show;
        }
        let any = false;
        for (const el of items()) any = visit(el, false) || any;
        const none = box.querySelector(".tf-none"); if (none) none.hidden = any;
      };
      box.addEventListener("input", apply);
      box.addEventListener("change", (e) => { if (e.target.matches("[data-tf-type]")) apply(); });
    });
  }

  // ---------------- Hierarchy ----------------
  /* Names only; an analysed asset's name opens its details, the arrow expands its children. */
  function treeHtml(node, depth = 0) {
    const m = node.metrics;
    const shown = inHierarchy(node), ordered = [...shown.filter((c) => !c.unused), ...shown.filter((c) => c.unused)]; // not used ones last
    const kids = ordered.map((c) => treeHtml(c, depth + 1)).join("");
    const name = m ? link(node, E(node.name)) : E(node.name);
    const label = `${name}${node.type === "root" ? "" : " " + tag(SHORT[node.type] || node.type, null, node.type)}${node.type === "module" ? versionTags(node) : ""}${node.ref ? " <small>opened by a button</small>" : ""}` +
      (node.error ? ` <span class="e" title="${E(node.error)}">✖ not loaded</span>` : "") + (node.unused ? ` ${tag(node.usedElsewhere ? "not used here" : "not used", "#8a94a6")}` : "") +
      (node.warning ? `<div class="w">▲ The applications this page opens could not be read: ${E(node.warning)}</div>` : "");
    const attrs = ` data-ti="${E(node.type)}" data-name="${E(String(node.name).toLowerCase())}"${node.unused ? ' data-unused="1"' : ""}`;
    if (!kids) return `<div class="leaf${node.unused ? " unused" : ""}"${attrs}>${label}</div>`;
    return `<details class="node${node.unused ? " unused" : ""}"${attrs}${depth < 2 && !node.unused ? " open" : ""}><summary>${label}</summary><div class="node-body">${kids}</div></details>`;
  }

  /* Organisation page: packages and their applications, nothing analysed yet. data-run-* starts an analysis. */
  function renderOrgTree(orgName, packages) {
    const list = packages.filter((p) => p.apps.length);
    if (!list.length) return '<p class="muted">No applications, automations or portal pages in this organisation.</p>';
    return `<section class="card tf"><h2>Hierarchy</h2><p class="muted">Click a name to analyse it.</p>` +
      treeFilterBar(["package", ...["application", "automation", "workflow", "page"].filter((t) => list.some((p) => p.apps.some((x) => (x.type || "application") === t)))]) + `<div class="leaf org"><b>${E(orgName)}</b></div><div class="tf-tree">` + list.map((p) =>
        `<details class="node" open data-ti="package" data-name="${E(String(p.name).toLowerCase())}"><summary><a href="#" data-run-package="${E(p.id)}">${E(p.name)}</a> ${tag("pkg", null, "package")} <small>(${p.apps.length})</small></summary><div class="node-body">` +
        p.apps.map((x) => `<div class="leaf" data-ti="${E(x.type || "application")}" data-name="${E(String(x.name).toLowerCase())}"><a href="#" data-run-item="${E(x.id)}" data-package="${E(p.id)}">${E(x.name)}</a> ${tag(SHORT[x.type || "application"], null, x.type || "application")}</div>`).join("") +
        "</div></details>").join("") + '</div><p class="muted tf-none" hidden>Nothing matches the filter.</p></section>' +
      '<section class="card" id="org-projections"><h2>IFS Cloud: projections</h2><p class="muted">The projections used by all flows of the organisation, with an Excel export per package. Loads every flow, so it only runs when you ask.</p>' +
      '<p><button type="button" data-org-projections>Scan projections</button></p><div class="org-proj-result"></div></section>';
  }

  /* Result of the on-demand organisation scan: the IFS Cloud calls (export buttons) and the projections. */
  function renderOrgScan(res) {
    const a = A.aggregate(res.unique, res.nodes), [appsRows, cloudRows] = splitRows(A.apiFunctionRows(res.unique, res.nodes));
    return `<p class="muted">${a.flows} flows and ${a.modules} modules analysed.</p>` + cloudSection(cloudRows, a) + (appsRows.length ? apps10Section(appsRows) : "") +
      (a.projections.size ? "" : '<p class="muted">No projections found.</p>');
  }

  // ---------------- Views ----------------
  /* mode "item": one flow is open, its phrases and errors are shown here directly; mode "package": phrases table per flow. */
  function renderIndex(root, res, a, mode) {
    const flows = res.unique.filter(([n]) => n.type !== "module");
    const rows = A.apiFunctionRows(res.unique, res.nodes);
    const chips = `<div class="chips"><span class="stat"><b>${a.flows}</b> flows</span><span class="stat"><b>${a.modules}</b> modules</span>` +
      `<a class="stat err" href="#issues" title="Errors and warnings per app and step"><b>${a.errors}</b> errors</a><a class="stat warn" href="#issues" title="Errors and warnings per app and step"><b>${a.warnings}</b> warnings</a>` +
      '<a class="stat" href="#ifs" title="Projections, modules, PL/SQL APIs and views">IFS overview</a></div>';
    const shownRoot = mode === "item" && root.children.length === 1 ? root.children[0] : root;
    const tree = `<section class="card tf" id="hierarchy"><h2>Hierarchy</h2><p class="muted">Click a name for its steps, errors and warnings.</p>` +
      treeFilterBar(typeOrder(treeTypes(shownRoot))) + `<div class="tf-tree">${treeHtml(shownRoot)}</div><p class="muted tf-none" hidden>Nothing matches the filter.</p></section>`;
    const [appsRows, cloudRows] = splitRows(rows);
    let rest = cloudSection(cloudRows, a) + (appsRows.length ? apps10Section(appsRows) : ""); // IFS Cloud card, APPs10 table, else nothing
    const top = root.children[0];
    if (mode === "item" && top && top.metrics && top.type !== "module") {
      const m = top.metrics;
      rest += `<section class="card"><h2>Phrases and translations</h2>${m.phrases.size || m.hardcoded.length ? phraseTabs(m, "top") : none}</section>` +
        `<section class="card" id="flow-issues"><h2>Errors and warnings</h2>${global.NovacuraSearch ? `<p class="muted">Click a step to show it in the designer.</p>${byAsset(res.unique, { paths: placesOf(root, res.unique) })}` : issueList(m.issues)}</section>`;
    } else rest += phrasesSection(flows);
    return chips + tree + rest + entitiesSection(a); // the entities part is last
  }

  function usageTree(titleText, mapping, extra, nameOf = (k) => k) {
    if (!mapping.size) return "";
    return `<h3>${E(titleText)} (${mapping.size})</h3>` + [...mapping].sort((x, y) => byText(x[0], y[0])).map(([k, v]) =>
      `<details><summary>${E(nameOf(k))} ${extra && extra.get(k) ? tag(extra.get(k), "#6a1b9a") : ""} <small>(${v.size})</small></summary>` +
      [...v].map(unK).sort(A.cmpTuple).map((x) => `<div class="leaf">${asset(...x)}</div>`).join("") + "</details>").join("");
  }

  function renderIfs(a) {
    const versions = new Map([...a.projections].map(([k, v]) => [k, v.version ? `IFS ${v.version}` : ""]));
    const nameOf = (k) => { const e = a.projections.get(k); return e.name + (e.module !== e.name ? `, module ${e.module}` : ""); };
    const body = usageTree("Projections", new Map([...a.projections].map(([p, v]) => [p, v.users])), versions, nameOf) + usageTree("Modules", a.other_modules) +
      usageTree("PL/SQL APIs", a.apis) + usageTree("Views", a.views);
    return `${back}<section class="card"><h2>IFS overview</h2>${body || none}</section>`;
  }

  /* Errors and warnings per asset and step, like the search results (lib/search.js), with steps that open in the designer. */
  const byAsset = (entries, opts) => global.NovacuraSearch ? global.NovacuraSearch.renderIssuesByAsset(entries, opts) : "";
  function placesOf(root, unique) { // unique node -> [[names of the assets above it]]
    const byKey = new Map();
    (function walk(n, path) {
      if (n.type !== "root" && n.type !== "package") { const k = A.nodeKey(n); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(path); }
      for (const c of n.children || []) walk(c, n.type === "root" ? path : [...path, n.name]);
    })(root, []);
    return new Map(unique.map(([n]) => [n, byKey.get(A.nodeKey(n)) || []]));
  }
  function renderIssues(unique, root) {
    if (global.NovacuraSearch) return `${back}<section class="card" id="issues-list"><h2>Errors and warnings</h2><p class="muted">Per application, component and step. Click a step to show it in the designer.</p>${byAsset(unique, { paths: root ? placesOf(root, unique) : null })}</section>`;
    return renderIssuesByMessage(unique);
  }
  function renderIssuesByMessage(unique) {
    const part = (sev) => {
      const grouped = new A.SetMap();
      for (const [n, m] of unique) if (n.type !== "module") for (const i of m.issues) if (i.sev === sev) grouped.addTo(i.msg, K(n.name, n.type));
      return [...grouped].sort((x, y) => y[1].size - x[1].size || byText(x[0], y[0])).map(([msg, names]) =>
        `<details class="issue"><summary><span class="${sev === "error" ? "e" : "w"}">${sev === "error" ? "✖" : "▲"} ${E(msg)}</span> <small>(${names.size})</small></summary>` +
        [...names].map(unK).sort(A.cmpTuple).map((x) => `<div class="step">${asset(...x)}</div>`).join("") + "</details>").join("") || none;
    };
    return `${back}<section class="card"><h2>Errors and warnings</h2><h3>Errors</h3>${part("error")}<h3>Warnings</h3>${part("warning")}</section>`;
  }

  function phraseTabs(m, id) {
    const tbl = (h, rows) => table(h, rows);
    const tabs = [
      ["Not used", m.unused.length, tbl(["Phrase", "Default text"], m.unused.map((k) => [`<code>${E(k)}</code>`, E((m.phrases.get(k) || {}).defaultValue || "")]))],
      ["Missing phrase", m.hardcoded.length, tbl(["Text", "Step"], m.hardcoded.map(([label, t, field, text]) => [E(text) + `<div class="muted">${E(field)}</div>`, stepHtml(label, t)]))],
      ["No translation", m.missing_detail.length, tbl(["Phrase", "Missing in"], m.missing_detail.map(([k, t, ls]) => [`<code>${E(k)}</code><div class="muted">${E(t)}</div>`, E(ls.join(", "))]))],
      ["Similar", m.similar.length, m.similar.map((g) => `<div class="group"><b>${g.kind === "same" ? "Same text" : "Similar text"}</b>` +
        g.items.map(([k, t]) => `<div class="step"><code>${E(k)}</code> ${E(t)}</div>`).join("") + "</div>").join("") || none]];
    return `<div class="phr"><p class="muted">${m.phrases.size} phrases · languages: ${E(m.languages.join(", ") || "-")}</p><div class="tabs">` +
      tabs.map(([n, c], i) => `<button type="button" data-tab="${id}-${i}">${E(n)} (${c})</button>`).join("") + "</div>" +
      tabs.map(([, , body], i) => `<div class="pane" data-pane="${id}-${i}">${body}</div>`).join("") + "</div>";
  }

  const lists = (titleText, items) => (items.length ? `<h3>${E(titleText)} (${items.length})</h3><ul>` + items.map((x) => `<li>${x}</li>`).join("") + "</ul>" : "");

  function renderDetail(node) {
    const m = node.metrics;
    const head = `${back}<h2>${E(node.name)} ${tag(node.type, null, node.type)}</h2>`;
    if (node.type === "module") {
      return head + `<section class="card"><p>${node.apart ? `From: ${E(node.apart)}<br>` : ""}Module version: ${E(A.moduleVersion(node) || "-")}<br>IFS Cloud version: ${E(m.version || "-")}<br>Projections: ${E([...m.projections].sort().join(", ") || "-")}</p>` +
        lists("Functions", m.functions.map((f) => `<code>${E(f)}</code>`)) + "</section>";
    }
    const out = [head, `<p class="tags">${stepTags(m)}</p>`, `<p class="muted">${m.steps} steps, ${m.unconnected} not connected to the start step, ${m.subworkflows} sub flows</p>`];
    const rows = A.apiFunctionRows([[node, m]]);
    const [appsRows, cloudRows] = splitRows(rows);
    if (cloudRows.length) out.push(`<section class="card"><h3>IFS Cloud: projections and calls</h3><p class="muted">${E(A.usageCounts(cloudRows))}</p>${apps10Block(cloudRows, false)}</section>`);
    if (appsRows.length) out.push(`<section class="card"><h3>APPs10: views, tables and APIs</h3><p class="muted">${E(A.usageCounts(appsRows))}</p>${apps10Block(appsRows, false)}</section>`);
    if (m.phrases.size || m.hardcoded.length) out.push(`<section class="card"><h3>Phrases and translations</h3>${phraseTabs(m, slug(node))}</section>`);
    out.push(`<section class="card"><h3>Errors and warnings</h3>${global.NovacuraSearch ? byAsset([[node, m]], { filter: false }) : issueList(m.issues)}</section>`);
    const projections = [], moduleKids = node.children.filter((c) => c.type === "module" && c.metrics);
    for (const c of moduleKids) for (const p of c.metrics.projections) projections.push([p, c]);
    const ifs = [
      lists("Projections", projections.sort((x, y) => byText(x[0], y[0])).map(([p, c]) => E(p) + versionTags(c))),
      lists("Projections called directly in scripts", [...m.projections.keys()].filter((p) => !projections.some((x) => x[0] === p)).sort().map(E)),
      lists("Modules", moduleKids.filter((c) => !c.metrics.projections.size).map((c) => E(c.name) + versionTags(c))),
      lists("PL/SQL APIs", [...m.apis].sort((x, y) => byText(x[0], y[0])).map(([k, v]) => `${E(k)}: ${E([...v].sort().join(", "))}`)),
      lists("Views", [...m.views.keys()].sort().map(E))].join("");
    if (ifs) out.push(`<section class="card"><h3>IFS overview</h3>${ifs}</section>`);
    return out.join("");
  }

  /* All views as sections; only one is visible at a time. */
  function renderPanel(root, res, mode) {
    const a = A.aggregate(res.unique, res.nodes);
    const sections = [`<section class="view" id="view-index">${renderIndex(root, res, a, mode)}</section>`,
      `<section class="view" data-view="ifs" hidden>${renderIfs(a)}</section>`, `<section class="view" data-view="issues" hidden>${renderIssues(res.unique, root)}</section>`];
    const done = new Set();
    for (const n of res.nodes) {
      if (n.metrics == null || done.has(slug(n))) continue;
      done.add(slug(n));
      sections.push(`<section class="view" data-view="d=${E(slug(n))}" hidden>${renderDetail(n)}</section>`);
    }
    return sections.join("");
  }

  /* Views (overview, IFS overview, errors, one asset), phrase tabs and the APPs10 filter, inside container. The views are switched
     in place by the links (href="#", "#ifs", "#issues", "#d=<slug>"): the side panel's address is not touched. */
  function initPanel(container) {
    if (container._faPanel) container._faPanel.abort(); // the container is reused for every result: one set of listeners
    const { signal } = (container._faPanel = new AbortController());
    function show(view) {
      let found = false;
      container.querySelectorAll("section.view").forEach((s) => { s.hidden = view ? s.dataset.view !== view : s.id !== "view-index"; found = found || !s.hidden; });
      if (!found) container.querySelector("#view-index").hidden = false;
      container.scrollIntoView({ block: "start" });
    }
    container.addEventListener("click", (e) => {
      const a = e.target.closest('a[href^="#"]');
      if (!a || !container.contains(a) || a.dataset.runItem !== undefined || a.dataset.runPackage !== undefined || a.dataset.showOrg !== undefined || a.dataset.showDeployed !== undefined || a.dataset.gotoItem !== undefined || a.dataset.reloadUrl !== undefined) return;
      e.preventDefault();
      show(decodeURIComponent(a.getAttribute("href").replace(/^#/, "")));
    }, { signal });
    initCards(container);
    if (global.NovacuraSearch) { global.NovacuraSearch.initSearch(container, "#issues-list"); global.NovacuraSearch.initSearch(container, "#flow-issues"); }
    show("");
  }

  /* The tabs and filters inside the cards (a result, or the organisation's projection scan). */
  function initCards(container) {
    container.querySelectorAll(".phr").forEach((box) => {
      const tabs = [...box.querySelectorAll("[data-tab]")];
      const open = (b) => {
        tabs.forEach((x) => x.classList.toggle("on", x === b));
        box.querySelectorAll(".pane").forEach((p) => { p.style.display = p.dataset.pane === b.dataset.tab ? "block" : "none"; });
      };
      tabs.forEach((b) => b.addEventListener("click", () => open(b)));
      if (tabs.length) open(tabs[0]);
    });
    initTreeFilters(container);
    for (const sec of container.querySelectorAll(".calls")) {
      const apply = () => {
        const q = (sec.querySelector(".filter") || {}).value?.toLowerCase().trim() || "";
        const on = new Set([...sec.querySelectorAll("[data-type-filter]")].filter((c) => c.checked).map((c) => c.dataset.typeFilter));
        const entOnly = !!(sec.querySelector("[data-entity-only]") || {}).checked;
        sec.querySelectorAll("tr.row").forEach((r) => { r.hidden = !on.has(r.dataset.type) || (q && !r.dataset.text.includes(q)) || (entOnly && !r.dataset.entity); });
        // hide group headers with no visible rows
        let subVisible = false, grpVisible = false;
        const all = [...sec.querySelectorAll("tbody tr")];
        for (let i = all.length - 1; i >= 0; i--) { // walk upwards: a header shows when a row below it (up to the next header) shows
          const tr = all[i];
          if (tr.classList.contains("row")) { if (!tr.hidden) subVisible = grpVisible = true; }
          else if (tr.classList.contains("sub")) { tr.hidden = !subVisible; subVisible = false; }
          else if (tr.classList.contains("grp")) { tr.hidden = !grpVisible; grpVisible = subVisible = false; }
        }
      };
      sec.addEventListener("input", apply);
      sec.addEventListener("change", apply);
    }
  }

  global.NovacuraPanel = { renderPanel, renderOrgTree, renderOrgScan, initPanel, initCards, initTreeFilters, escapeHtml: E };
})(typeof globalThis !== "undefined" ? globalThis : this);
