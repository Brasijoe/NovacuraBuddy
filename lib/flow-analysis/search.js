/* Text search over a loaded tree (lib/tree.js): every application, component, portal page and module below the level open in the Hub.
 * Looks in asset names, step labels, every text in a step's configuration (SQL, scripts, texts, conditions, …), phrases with their
 * translations, and module source. Steps come from replaying the designer events (NovacuraDiff.flowState), so later
 * configuration changes and sub flows are included. An asset used in several places is listed once, with every place it is used. */
(function (global) {
  "use strict";
  const D = global.NovacuraDiff || (typeof require === "function" ? require("./diff.js") : null);
  const SKIP_KEYS = new Set(["location", "position", "attribution", "id", "arrowId", "stepId", "subworkflowId", "componentId", "moduleId"]); // layout and ids
  const MAX_HITS = 2000;

  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  function matcher(query, opts = {}) {
    const q = String(query || "").trim();
    if (!q) return null;
    const re = new RegExp(opts.wholeWord ? `(?<![\\w])${escapeRe(q)}(?![\\w])` : escapeRe(q), opts.matchCase ? "g" : "gi");
    return (text) => { re.lastIndex = 0; const out = []; let m; while ((m = re.exec(text))) { out.push([m.index, m.index + m[0].length]); if (!m[0].length) re.lastIndex++; } return out; };
  }

  /* Where in a (possibly long) text the matches are: one entry per matching line, with the line number for multi-line text. */
  function snippets(text, find) {
    const lines = String(text).split(/\r?\n/), out = [];
    lines.forEach((line, i) => { const ranges = find(line); if (ranges.length) out.push({ line: lines.length > 1 ? i + 1 : null, text: line, ranges }); });
    return out;
  }

  /* Leaf strings of a configuration by path ("command.commandText", "controls[2].label"). */
  function* leaves(v, path = "") {
    if (typeof v === "string") yield [path, v];
    else if (typeof v === "number" || typeof v === "boolean") return;
    else if (Array.isArray(v)) for (let i = 0; i < v.length; i++) yield* leaves(v[i], `${path}[${i}]`);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (!SKIP_KEYS.has(k)) yield* leaves(x, path ? `${path}.${k}` : k);
  }

  /* Sub flows of a definition: names (after the step that opens them) and their path from the main flow, as the designer's own step
     links use it (?item=<step id>&docPath=<sub flow id>.<sub flow id>). */
  const infoCache = new WeakMap();
  function graphInfo(def) {
    if (!def || typeof def !== "object") return { names: new Map(), paths: new Map() };
    if (infoCache.has(def)) return infoCache.get(def);
    const st = D.flowState(def), parent = new Map();
    for (const [gid, g] of st.graphs) for (const s of g.steps.values()) {
      (function find(v) {
        if (Array.isArray(v)) v.forEach(find);
        else if (v && typeof v === "object") { if (typeof v.subworkflowId === "string" && !parent.has(v.subworkflowId)) parent.set(v.subworkflowId, gid); Object.values(v).forEach(find); }
      })(s.configuration);
    }
    const paths = new Map();
    for (const gid of st.graphs.keys()) {
      const path = [];
      for (let g = gid, n = 0; g && g !== "main" && n < 50; g = parent.get(g), n++) path.unshift(g);
      paths.set(gid, path);
    }
    const info = { names: st.subNames, paths, state: st };
    infoCache.set(def, info);
    return info;
  }

  /* Matches inside one asset: [{where: "name"|"step"|"phrase"|"source"|"flow", step?, graph?, field, line, text, ranges}]. */
  function searchAsset(node, find) {
    const hits = [], add = (h, text) => { for (const s of snippets(text, find)) hits.push({ ...h, ...s }); };
    add({ where: "name", field: "name" }, node.name);
    if (node.def && D) {
      const info = graphInfo(node.def), st = info.state;
      for (const [gid, g] of st.graphs) {
        const graph = gid === "main" ? null : st.subNames.get(gid) || "sub flow";
        for (const s of g.steps.values()) {
          const step = { id: s.id, label: s.label || "", stepType: s.stepType, path: info.paths.get(gid) || [] };
          if (s.label) add({ where: "step", step, graph, field: "label" }, s.label);
          for (const [path, text] of leaves(s.configuration)) add({ where: "step", step, graph, field: path }, text);
        }
        for (const a of g.arrows.values()) if (a.label) add({ where: "flow", graph, field: "arrow label" }, a.label);
      }
      for (const [key, p] of st.phrases) {
        add({ where: "phrase", key, field: "key" }, key);
        if (p.defaultValue) add({ where: "phrase", key, field: "default" }, p.defaultValue);
        for (const [lang, t] of Object.entries(p.translations || {})) if (typeof t === "string") add({ where: "phrase", key, field: lang }, t);
      }
      for (const name of st.modules) add({ where: "flow", field: "module used" }, name);
      if (st.outputs) for (const [path, text] of leaves(st.outputs)) add({ where: "flow", field: `output variables ${path}`.trim() }, text);
    }
    if (typeof node.source === "string") add({ where: "source", field: "source" }, node.source);
    return hits;
  }

  /* Search the tree. Returns {query, assets: [{name, type, id, paths: [["App", "Comp"], …], hits}], total, truncated, searched}. */
  function searchTree(root, query, opts = {}) {
    const find = matcher(query, opts);
    const res = { query: String(query || "").trim(), assets: [], total: 0, truncated: false, searched: 0 };
    if (!find || !root) return res;
    const seen = new Map(); // asset key -> result entry (each asset searched once)
    (function walk(node, path) {
      const isAsset = node.type !== "root" && node.type !== "package";
      const here = node.type === "root" ? path : [...path, node.name];
      if (isAsset) {
        const key = node.id ? `id:${node.id}` : `${node.type}:${node.name}:${node.def ? node.def.headVersionId || "" : ""}`;
        if (seen.has(key)) seen.get(key).paths.push(path);
        else {
          res.searched++;
          const entry = { name: node.name, type: node.type, id: node.id || null, paths: [path], hits: [], error: node.error || null };
          seen.set(key, entry);
          if (res.total < MAX_HITS) {
            entry.hits = searchAsset(node, find);
            if (res.total + entry.hits.length > MAX_HITS) { entry.hits = entry.hits.slice(0, MAX_HITS - res.total); res.truncated = true; }
            res.total += entry.hits.length;
          } else res.truncated = true;
        }
      }
      for (const c of node.children || []) walk(c, here);
    })(root, []);
    res.assets = [...seen.values()].filter((a) => a.hits.length);
    return res;
  }

  // ---------------- panel output ----------------
  const E = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
  const SHORT = { application: "app", automation: "auto", workflow: "flow", component: "comp", module: "mod", phrasebook: "phrase", page: "page", package: "pkg" };
  const STEP_ICONS = new Set(["assertion", "assignment", "checkpoint", "component", "decision", "end", "event", "machine", "module", "notification", "script", "split", "start", "table", "user"]);
  const CONTEXT = 60; // characters shown around a match in a long line

  function markHtml(text, ranges) {
    let first = ranges[0][0], last = ranges[ranges.length - 1][1], from = 0, to = text.length;
    if (text.length > CONTEXT * 2 + (last - first)) { from = Math.max(0, first - CONTEXT); to = Math.min(text.length, last + CONTEXT); }
    let html = from > 0 ? "…" : "", pos = from;
    for (const [a, b] of ranges) { if (b <= from || a >= to) continue; html += E(text.slice(pos, Math.max(pos, a))) + `<mark>${E(text.slice(Math.max(pos, a), b))}</mark>`; pos = b; }
    return html + E(text.slice(pos, to)) + (to < text.length ? "…" : "");
  }
  const stepLabel = (s) => `<span class="stype">${STEP_ICONS.has(s.stepType) ? `<img src="icons/steps/${E(s.stepType)}.svg" alt="">` : ""}${E(s.label || s.stepType || "step")}</span>`;
  /* A step that opens in the designer when clicked (panel.js: data-goto-*): scrolls to and selects it when that flow is open in the tab,
     otherwise opens the flow at that step in a new tab. Without an asset id or step id: the label only. */
  const stepLink = (assetId, s) => (assetId && s.id
    ? `<a href="#" class="goto" data-goto-item="${E(assetId)}" data-goto-step="${E(s.id)}" data-goto-path="${E((s.path || []).join("."))}" title="Show this step in the designer">${stepLabel(s)}</a>`
    : stepLabel(s));

  /* Opens an application or component in the designer (panel.js); hidden while that flow is the open one. "" without an id. */
  const openLink = (id, href = "#") => (id ? ` <a href="${E(href)}" class="open-link" data-goto-item="${E(id)}" title="Open in the Hub designer (new tab)">Open ↗</a>` : "");

  function hitGroups(hits) { // steps (one group per step), phrases (one per key), the rest one line each
    const groups = new Map();
    for (const h of hits) {
      const k = h.where === "step" ? `s:${h.graph || ""}:${h.step.id}` : h.where === "phrase" ? `p:${h.key}` : `${h.where}:${h.field}:${groups.size}`;
      if (!groups.has(k)) groups.set(k, { head: h, hits: [] });
      groups.get(k).hits.push(h);
    }
    return [...groups.values()];
  }
  const fieldLine = (h) => `<div class="sh"><code>${E(h.field)}${h.line ? `:${h.line}` : ""}</code> <span class="st">${markHtml(h.text, h.ranges)}</span></div>`;

  /* designerUrl(asset) -> link to open it in the Hub, or null. */
  function renderSearch(res, opts = {}) {
    const url = opts.designerUrl || (() => null);
    const scope = opts.scope ? ` in <b>${E(opts.scope)}</b>` : "";
    if (!res.query) return '<p class="muted">Type a text to search for.</p>';
    const head = `<section class="card" id="search-results"><h2>Search: “${E(res.query)}”</h2><p class="muted">` +
      (res.total ? `${res.total}${res.truncated ? "+" : ""} match${res.total === 1 ? "" : "es"} in ${res.assets.length} of ${res.searched} assets${scope}.` : `No matches in ${res.searched} assets${scope}.`) +
      (res.truncated ? ` Only the first ${MAX_HITS} matches are shown; search for a longer text to narrow it down.` : "") + "</p>";
    if (!res.assets.length) return head + "</section>";
    const order = ["application", "automation", "workflow", "page", "component", "module"];
    const assets = [...res.assets].sort((a, b) => ((order.indexOf(a.type) + 1 || 9) - (order.indexOf(b.type) + 1 || 9)) || a.name.localeCompare(b.name));
    const filter = `<div class="filters"><input class="filter" type="search" placeholder="Filter the results"></div>`;
    return head + filter + assets.map((a) => {
      const link = url(a), where = a.paths.filter((p) => p.length).map((p) => p.map(E).join(" › "));
      const body = hitGroups(a.hits).map(({ head: h, hits }) => {
        if (h.where === "step") return `<div class="sg"><div class="sgh">${stepLink(a.id, h.step)}${h.graph ? ` <small>in sub flow ${E(h.graph)}</small>` : ""}</div>${hits.map(fieldLine).join("")}</div>`;
        if (h.where === "phrase") return `<div class="sg"><div class="sgh">Phrase <code>${E(h.key)}</code></div>${hits.map(fieldLine).join("")}</div>`;
        if (h.where === "name") return `<div class="sg"><div class="sgh">Name</div><div class="sh"><span class="st">${markHtml(h.text, h.ranges)}</span></div></div>`;
        if (h.where === "source") return `<div class="sg"><div class="sgh">Module source</div>${hits.map(fieldLine).join("")}</div>`;
        return `<div class="sg"><div class="sgh">${E(h.field)}${h.graph ? ` <small>in sub flow ${E(h.graph)}</small>` : ""}</div><div class="sh"><span class="st">${markHtml(h.text, h.ranges)}</span></div></div>`;
      }).join("");
      return `<details class="sr" open data-text="${E((a.name + " " + where.join(" ")).toLowerCase())}"><summary><b>${E(a.name)}</b> <span class="tag ${E(a.type)}">${E(SHORT[a.type] || a.type)}</span> ` +
        `<small>${a.hits.length} match${a.hits.length === 1 ? "" : "es"}</small>${link ? openLink(a.id, link) : ""}</summary>` +
        (where.length ? `<p class="muted sp">${where.length > 1 ? `Used in ${where.length} places: ` : "In "}${where.join("; ")}</p>` : "") + body + "</details>";
    }).join("") + '<p class="muted sr-none" hidden>Nothing matches the filter.</p></section>';
  }

  /* Result filter: hides assets whose name, place or matched lines do not contain the filter text. */
  function initSearch(container, selector = "#search-results") {
    const sec = container.querySelector(selector);
    if (!sec) return;
    const input = sec.querySelector(".filter");
    if (!input) return;
    input.addEventListener("input", () => {
      const q = input.value.toLowerCase().trim();
      let any = false;
      sec.querySelectorAll("details.sr").forEach((d) => { d.hidden = !!q && !((d.dataset.text || "").includes(q) || d.textContent.toLowerCase().includes(q)); any = any || !d.hidden; });
      sec.querySelector(".sr-none").hidden = any;
    });
  }

  // ---------------- errors and warnings, laid out like the search results ----------------
  /* entries: [[node, metrics]] (unique assets). Per asset (errors first): name, counts, then per step (clickable) its errors and warnings;
     issues of the flow itself under "Flow"; steps not connected listed one by one. paths: Map asset key -> places used ([[names]]). */
  function renderIssuesByAsset(entries, opts = {}) {
    const list = entries.filter(([n, m]) => n.type !== "module" && m && m.issues && m.issues.length).map(([n, m]) => {
      const errors = m.issues.filter((i) => i.sev === "error").reduce((s, i) => s + (i.count || 1), 0);
      const warnings = m.issues.filter((i) => i.sev !== "error").reduce((s, i) => s + (i.count || 1), 0);
      return { n, m, errors, warnings };
    }).sort((x, y) => y.errors - x.errors || y.warnings - x.warnings || String(x.n.name).localeCompare(String(y.n.name)));
    if (!list.length) return '<p class="muted">No errors or warnings.</p>';
    const sevIcon = (sev) => `<span class="${sev === "error" ? "e" : "w"}">${sev === "error" ? "✖" : "▲"}</span>`;
    const filter = opts.filter === false ? "" : '<div class="filters"><input class="filter" type="search" placeholder="Filter by app, step or message"></div>';
    return filter + list.map(({ n, m, errors, warnings }) => {
      const info = graphInfo(n.def), steps = new Map(), flow = [];
      const stepOf = (sid, gid, label, kind) => ({ id: sid, label, stepType: kind, path: info.paths.get(gid) || [], graph: gid && gid !== "main" ? info.names.get(gid) || "sub flow" : null });
      for (const i of [...m.issues].sort((x, y) => (x.sev === "error" ? 0 : 1) - (y.sev === "error" ? 0 : 1))) {
        if (i.sid) {
          const k = `${i.gid || ""}:${i.sid}`;
          if (!steps.has(k)) steps.set(k, { step: stepOf(i.sid, i.gid, i.step, i.kind), lines: [] });
          steps.get(k).lines.push(`<div class="sh">${sevIcon(i.sev)} ${E(i.msg)}</div>`);
        } else if (i.items && i.items.length) {
          const ids = i.item_ids || [];
          flow.push(`<div class="sh">${sevIcon(i.sev)} ${E(i.msg)} <small>(${i.count || i.items.length})</small></div>` +
            i.items.map(([label, tag], j) => `<div class="sh ind">${stepLink(n.id, { ...stepOf(ids[j] && ids[j][0], ids[j] && ids[j][1], label, ({ db: "machine", email: "machine" })[String(tag).split(":")[0]] || String(tag).split(":")[0]) })}${ids[j] && ids[j][1] && ids[j][1] !== "main" ? ` <small>in sub flow ${E(info.names.get(ids[j][1]) || "")}</small>` : ""}</div>`).join(""));
        } else flow.push(`<div class="sh">${sevIcon(i.sev)} ${E(i.msg)}${i.gid && i.gid !== "main" ? ` <small>(sub flow ${E(info.names.get(i.gid) || i.gid)})</small>` : ""}</div>`);
      }
      const where = (opts.paths && opts.paths.get(n) || []).filter((p) => p.length).map((p) => p.map(E).join(" › "));
      const counts = [errors ? `<span class="e">${errors} error${errors === 1 ? "" : "s"}</span>` : "", warnings ? `<span class="w">${warnings} warning${warnings === 1 ? "" : "s"}</span>` : ""].filter(Boolean).join(" · ");
      return `<details class="sr" open><summary><b>${E(n.name)}</b> <span class="tag ${E(n.type)}">${E(SHORT[n.type] || n.type)}</span> <small>${counts}</small>` +
        openLink(n.id) + "</summary>" +
        (where.length ? `<p class="muted sp">${where.length > 1 ? `Used in ${where.length} places: ` : "In "}${where.join("; ")}</p>` : "") +
        (flow.length ? `<div class="sg"><div class="sgh">Flow</div>${flow.join("")}</div>` : "") +
        [...steps.values()].map(({ step, lines }) => `<div class="sg"><div class="sgh">${stepLink(n.id, step)}${step.graph ? ` <small>in sub flow ${E(step.graph)}</small>` : ""}</div>${lines.join("")}</div>`).join("") +
        "</details>";
    }).join("") + '<p class="muted sr-none" hidden>Nothing matches the filter.</p>';
  }

  const api = { searchTree, searchAsset, matcher, renderSearch, initSearch, renderIssuesByAsset, graphInfo, stepLink, openLink, markHtml, MAX_HITS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.NovacuraSearch = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
