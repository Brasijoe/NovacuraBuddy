/* Where the organisation's flow variables (Hub page "Variables") are used. A flow reads one as environment.<Name>: in assignment
 * templates, decision conditions, SQL, scripts and texts. A flow variable is only known by its name there, never by its id.
 *
 * Light on the Hub: the package and library lists name every asset once with its version, so nothing is read through consists-of, and
 * each asset is read once. What was found is kept per asset version, so the next check only reads the assets that changed.
 * One check covers every flow variable. Their values are never read or kept. */
(function (global) {
  "use strict";
  const S = global.NovacuraSearch || (typeof require === "function" ? require("./search.js") : null);
  const REF = /(?<![\w.])environment\.([A-Za-z_]\w*)/gi;
  const APP_TYPES = new Set(["application", "automation", "workflow"]);
  const CACHE_V = 2, AROUND = 70; // characters kept around a use

  const findRefs = (text) => [...String(text).matchAll(REF)].map((m) => [m.index, m.index + m[0].length]);
  /* A use after // (or -- in SQL) on its line is commented out; "https://" is not a comment. */
  const commented = (line, at, field) => /(^|[^:])\/\//.test(line.slice(0, at)) || (/commandText$/.test(field) && line.slice(0, at).includes("--"));

  /* The flow variable uses in one asset: [{name, where, step?, graph?, field, line, text, ranges, commented?, variable?, variableUses?}].
     variable: the assignment only copies it to this variable of the flow ({environment.AppOwner} -> AppOwner), variableUses = matches of it in the asset. */
  function refsOf(node) {
    const configs = new Map();
    if (node.def) for (const g of S.graphInfo(node.def).state.graphs.values()) for (const s of g.steps.values()) configs.set(s.id, s.configuration);
    const out = [];
    for (const h of S.searchAsset(node, findRefs)) for (const [a, b] of h.ranges) {
      const from = Math.max(0, a - AROUND), to = Math.min(h.text.length, b + AROUND);
      const r = { name: h.text.slice(a, b).split(".")[1], where: h.where, field: h.field, line: h.line, text: (from ? "…" : "") + h.text.slice(from, to) + (to < h.text.length ? "…" : "") };
      const at = a - from + (from ? 1 : 0);
      r.ranges = [[at, at + b - a]];
      if (h.step) r.step = h.step;
      if (h.graph) r.graph = h.graph;
      if (h.key) r.key = h.key;
      if (commented(h.text, a, h.field)) r.commented = true;
      const m = h.step && /^assignments\[(\d+)\]\.template$/.exec(h.field);
      const as = m && ((configs.get(h.step.id) || {}).assignments || [])[m[1]];
      if (as && as.targetVariableName && /^\s*\{\s*environment\.\w+\s*\}\s*$/i.test(as.template)) {
        r.variable = as.targetVariableName;
        const others = S.searchAsset(node, S.matcher(`${r.variable}`, { matchCase: true, wholeWord: true }));
        r.variableUses = others.filter((o) => o.where !== "name" && !/targetVariableName$/.test(o.field))
          .reduce((n, o) => n + o.ranges.filter(([x]) => !/environment\.$/i.test(o.text.slice(0, x))).length, 0);
      }
      out.push(r);
    }
    return out;
  }

  /* The listed assets that a step of the flow really uses, by the hierarchy's rules (analysis.js markUnused): a component by its id in a step,
     a module by "Name." or "open Name". Steps in sub flows count too. */
  const strings = (v) => (typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : []);
  function usedAssets(def, listed) {
    const text = [...S.graphInfo(def).state.graphs.values()].flatMap((g) => [...g.steps.values()].map((s) => strings(s.configuration).join("\n").replace(/\/\/[^\n]*/g, ""))).join("\n");
    const name = (n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return listed.filter((a) => (a.type === "module" ? new RegExp(`\\b${name(a.name)}\\s*\\.|^\\s*open\\s+${name(a.name)}\\b`, "mi").test(text) : text.includes(a.id))).map((a) => a.id);
  }

  /* Every asset of the organisation once: assets = Map id -> {id, name, type, version, stamp, pkg, pkgId, lists: [ids of the assets it lists]},
     and the products (applications, automations, portal pages, …): [{id, name, type, pkg, pkgId, lists}]. */
  async function listAssets(loader) {
    const pkgs = await loader.packages(), assets = new Map(), products = [];
    const listsOf = (x, id) => (((x.mainBranch || {}).versionInfo || {}).assets || []).map((u) => u.assetId).filter((u) => u !== id);
    const add = (id, x, type, pkg) => {
      const b = x.mainBranch || {};
      if (id && !assets.has(id)) assets.set(id, { id, name: x.name || "(no name)", type, version: b.headVersionId || null, stamp: `${b.headVersionId || ""}|${b.lastSavedDate || ""}`, pkg: pkg ? pkg.name : "App Library", pkgId: pkg ? pkg.id : null, lists: listsOf(x, id) });
    };
    const all = await Promise.all([loader.libraryAssets().then((a) => [null, [], a || []]),
      ...pkgs.map(async (p) => { const [prods, own] = await Promise.all([loader.products(p.id), loader.packageAssets(p.id)]); return [p, prods || [], own || []]; })]);
    for (const [p, prods, own] of all) {
      for (const x of prods) {
        const id = loader.productItemId(x);
        if (APP_TYPES.has(x.type)) add(id, x, x.type, p);
        products.push({ id, name: x.name, type: x.type, pkg: p.name, pkgId: p.id, lists: listsOf(x, id) });
      }
      for (const x of own) if (x.type === "component" || x.type === "module") add(x.id, x, x.type, p);
    }
    return { assets, products };
  }

  /* Who uses what: nodes = {id: {name, type, pkg, pkgId, unused}} and parents = {id: [ids of the flows and portal pages whose steps use it]}.
     Where the steps are not known (a portal page, a flow that could not be read) every listed asset counts as used. An asset is unused when
     no product reaches it. */
  function usage(assets, products, items) {
    const nodes = {}, parents = {}, reached = new Set();
    const uses = (id, lists) => ((items[id] && items[id].used) || lists).filter((u) => u !== id);
    const all = new Map([...assets.values(), ...products].map((x) => [x.id, x]));
    for (const x of all.values()) for (const u of new Set(uses(x.id, x.lists))) (parents[u] = parents[u] || []).push(x.id);
    const todo = products.map((p) => p.id);
    while (todo.length) { const id = todo.pop(); if (reached.has(id)) continue; reached.add(id); const x = all.get(id); if (x) todo.push(...uses(id, x.lists)); }
    for (const x of all.values()) nodes[x.id] = { name: x.name, type: x.type, pkg: x.pkg, pkgId: x.pkgId, unused: !reached.has(x.id) };
    return { nodes, parents };
  }

  /* The check. store = {get(), set(cache)} keeps what was found per asset version; fresh = read everything again.
     Returns {assets: [{id, name, type, pkg, pkgId, unused, refs}] (only those with uses), nodes and parents (see usage), checked, read, failed: [{name, type, pkg, error}], at}. */
  async function scan(loader, store, { fresh = false } = {}) {
    const { assets: byId, products } = await listAssets(loader), assets = [...byId.values()];
    const kept = (!fresh && (await store.get())) || {}, old = kept.v === CACHE_V ? kept.items || {} : {};
    const items = {}, failed = [];
    let read = 0;
    const save = () => store.set({ v: CACHE_V, items });
    try {
      const done = await Promise.allSettled(assets.map(async (a) => {
        const c = old[a.id];
        if (c && a.version && c.stamp === a.stamp) { items[a.id] = c; return; }
        try {
          const node = { name: "", type: a.type, def: null, source: null }; // no name: a flow's name is not a use
          if (a.type === "module") { if (!a.version) throw new Error("no saved version"); node.source = await loader.moduleSource(a.id, a.version); }
          else {
            node.def = await loader.definition(a.id);
            if (!node.def || !Array.isArray(node.def.data)) throw new Error("no flow definition in the answer");
          }
          const listed = node.def ? [...new Set([...a.lists, ...(node.def.assets || []).map((u) => u.assetId)])].map((id) => byId.get(id)).filter(Boolean) : [];
          items[a.id] = { stamp: a.stamp, refs: refsOf(node), used: node.def ? usedAssets(node.def, listed) : [] };
          read++;
        } catch (err) {
          if (err.status === 401) throw err;
          failed.push({ name: a.name, type: a.type, pkg: a.pkg, error: err.message });
        }
      }));
      const bad = done.find((d) => d.status === "rejected");
      if (bad) throw bad.reason;
    } finally { await save(); } // also after an expired sign-in: the retry goes on from here
    const { nodes, parents } = usage(byId, products, items);
    return { at: Date.now(), checked: assets.length - failed.length, read, failed, nodes, parents,
      assets: assets.filter((a) => items[a.id] && items[a.id].refs.length).map((a) => ({ id: a.id, ...nodes[a.id], refs: items[a.id].refs })) };
  }

  /* Uses per flow variable, in the list's order: [{name, description, uses, commentedOnly, apps: [the applications whose own steps read it], parts: [the components and modules
     that read it, also those no application uses], assets: [{…asset, refs}]}].
     Names that flows read but the list does not have are left out. Upper and lower case are treated as the same name. */
  function byVariable(variables, res) {
    const rows = new Map(variables.map((v) => [v.name.toLowerCase(), { name: v.name, description: v.description || "", assets: [] }]));
    for (const a of res.assets) for (const r of a.refs) {
      const row = rows.get(r.name.toLowerCase());
      if (!row) continue;
      let e = row.assets.find((x) => x.id === a.id);
      if (!e) row.assets.push(e = { ...a, refs: [] });
      e.refs.push(r);
    }
    const out = [...rows.values()];
    for (const row of out) {
      const live = row.assets.filter((a) => a.refs.some((r) => !r.commented));
      row.uses = live.reduce((n, a) => n + a.refs.filter((r) => !r.commented).length, 0);
      row.commentedOnly = !!row.assets.length && !row.uses;
      row.assets.sort(byUse);
      row.apps = row.assets.filter((a) => APP_TYPES.has(a.type) && live.includes(a)); // not the ones that only use an asset that reads it
      row.parts = row.assets.filter((a) => !APP_TYPES.has(a.type) && live.includes(a));
    }
    return out;
  }

  // ---------------- panel output ----------------
  const E = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
  const many = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

  function useLine(r) {
    const place = r.where === "step" ? "" : `<div class="sgh">${r.where === "phrase" ? `Phrase <code>${E(r.key)}</code>` : r.where === "source" ? "Module source" : "Flow"}</div>`;
    return `${place}<div class="sh"><code>${E(r.field)}${r.line ? `:${r.line}` : ""}</code> <span class="st">${S.markHtml(r.text, r.ranges)}</span>${r.commented ? ' <small>(commented out)</small>' : ""}</div>` +
      (r.variable ? `<div class="sh"><small>Copied to <b>${E(r.variable)}</b>, which this flow uses in ${many(r.variableUses, "place")}.</small></div>` : "");
  }
  /* As in the hierarchy (render.js treeHtml): short type tags, names that open the item's analysis (data-variable-item), and a component or
     module that no application uses is gray, tagged "not used", and comes last. */
  const SHORT = { application: "app", automation: "auto", workflow: "flow", component: "comp", module: "mod", page: "page" };
  const label = (id, x) => (x.type === "component" || APP_TYPES.has(x.type) ? `<a href="#" data-variable-item="${E(id)}" data-package="${E(x.pkgId || "")}" title="Steps, errors and warnings">${E(x.name)}</a>` : E(x.name)) +
    ` <span class="tag ${E(x.type)}">${E(SHORT[x.type] || x.type)}</span>${x.unused ? ' <span class="tag" style="background:#8a94a6">not used</span>' : ""}`;
  const byUse = (x, y) => x.unused - y.unused || APP_TYPES.has(y.type) - APP_TYPES.has(x.type) || String(x.pkg).localeCompare(String(y.pkg)) || x.name.localeCompare(y.name);

  /* The hierarchy upwards: what uses the asset, and what uses that, up to the applications. */
  function usersHtml(id, res, path = [id]) {
    return (res.parents[id] || []).filter((p) => !path.includes(p)).map((p) => [p, res.nodes[p]]).sort((x, y) => byUse(x[1], y[1])).map(([p, x]) => {
      const up = usersHtml(p, res, [...path, p]), gray = x.unused ? " unused" : "";
      const text = `${label(p, x)}${up ? "" : ` <small>${E(x.pkg)}</small>`}`;
      return up ? `<details class="node${gray}" open><summary>${text}</summary><div class="node-body">${up}</div></details>` : `<div class="leaf${gray}">${text}</div>`;
    }).join("");
  }
  /* One application or asset that reads the variable: the steps, then what uses it (closed). */
  function assetUses(a, res) {
    const steps = new Map();
    for (const r of a.refs) { const k = r.step ? `${(r.step.path || []).join(".")}:${r.step.id}` : `x${steps.size}`; if (!steps.has(k)) steps.set(k, []); steps.get(k).push(r); }
    const users = APP_TYPES.has(a.type) ? "" : usersHtml(a.id, res);
    return `<div class="pu-asset${a.unused ? " unused" : ""}"><b>${label(a.id, a)}</b> <a href="#" class="open-link" data-goto-item="${E(a.id)}" title="Open in the Hub designer (new tab)">Open ↗</a> <small>${E(a.pkg)}</small>` +
      [...steps.values()].map((rs) => `<div class="sg">${rs[0].step ? `<div class="sgh">${S.stepLink(a.id, rs[0].step)}${rs[0].graph ? ` <small>in sub flow ${E(rs[0].graph)}</small>` : ""}</div>` : ""}${rs.map(useLine).join("")}</div>`).join("") +
      (users ? `<details class="node"><summary>Used in</summary><div class="node-body">${users}</div></details>` : "") + "</div>";
  }

  /* The result of a check: every flow variable of the list with the applications and assets that read it, the steps
     under each, and for an asset what uses it. */
  function renderVariables(variables, res) {
    const when = new Date(res.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), incomplete = res.failed.length > 0;
    const line = (v) => {
      const count = v.uses ? [v.apps.length && many(v.apps.length, "application"), v.parts.length && many(v.parts.length, "asset")].filter(Boolean).join(" · ") : v.commentedOnly ? "only in commented-out code" : incomplete ? "no use found" : "not used";
      return `<details class="sr${v.uses ? "" : " fv-unused"}" data-text="${E(v.name.toLowerCase())}"><summary><b>${E(v.name)}</b> <small>${count}</small></summary>` +
        (v.description ? `<p class="muted sp">${E(v.description)}</p>` : "") +
        (v.assets.map((a) => assetUses(a, res)).join("") || '<p class="muted sp">No flow, component or module reads this variable.</p>') + "</details>";
    };
    return `<section class="card" id="search-results"><h2>Flow variables (${variables.length})</h2>` +
      `<p class="muted">Analysed ${many(res.checked, "asset")} at ${E(when)}, ${res.read} read from Flow, the rest unchanged since the last analysis. <a href="#" data-variables-fresh title="Read every flow again, also the unchanged ones">Read all again</a></p>` +
      (incomplete ? `<details><summary class="w">▲ ${many(res.failed.length, "asset")} could not be read, so uses may be missing</summary>${res.failed.map((f) => `<div class="step">${E(f.name)} <small>${E(f.type)}, ${E(f.pkg)}: ${E(f.error)}</small></div>`).join("")}</details>` : "") +
      '<div class="filters"><input class="filter" type="search" placeholder="Filter by variable, application or step"></div>' +
      byVariable(variables, res).map(line).join("") + '<p class="muted sr-none" hidden>Nothing matches the filter.</p></section>';
  }

  const api = { refsOf, listAssets, scan, byVariable, renderVariables };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.NovacuraFlowVariables = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
