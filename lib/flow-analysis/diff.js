/* Differences between two versions of an application or component definition (the designer JSON: {name, itemType, assets, data[]}).
 * The event list is replayed into steps, arrows, phrases, languages, modules and assets per graph (main flow and sub flows), then the two
 * states are compared. Layout only (locations, annotations, moved items) is ignored. */
(function (global) {
  "use strict";
  const LAYOUT_KEYS = new Set(["location", "position", "attribution"]); // where a step sits on the canvas; who saved it and when (not a change)
  const LONG_TEXT = 80; // strings longer than this, or with line breaks, get a line-by-line diff

  // ---------------- state from events ----------------
  function emptyGraph() { return { steps: new Map(), arrows: new Map() }; }
  function flowState(def) {
    const s = { name: def && def.name, itemType: def && def.itemType, graphs: new Map([["main", emptyGraph()]]), phrases: new Map(), languages: [],
      modules: new Set(), assets: new Map(), outputs: null, subNames: new Map() };
    const graph = (id) => { if (!s.graphs.has(id)) s.graphs.set(id, emptyGraph()); return s.graphs.get(id); };
    function play(events, gid) {
      for (const ev of events || []) {
        const t = ev && ev.type, g = graph(gid);
        if (!t) continue;
        if (t === "batch") play(ev.events, gid);
        else if (t === "step-created") g.steps.set(ev.id, { id: ev.id, stepType: ev.stepType, label: ev.label, configuration: ev.configuration });
        else if (t === "arrow-created") g.arrows.set(ev.id || `${ev.fromStep}>${ev.toStep}`, { id: ev.id, fromStep: ev.fromStep, toStep: ev.toStep, arrowKind: ev.arrowKind, label: ev.label });
        else if (t === "configuration-changed" && g.steps.has(ev.stepId)) g.steps.get(ev.stepId).configuration = ev.configuration;
        else if (/-deleted$|-removed$/.test(t) && !/^phrase|^language|^module/.test(t)) { // tolerate delete events if a definition has them
          const id = ev.id || ev.stepId || ev.arrowId;
          g.steps.delete(id); g.arrows.delete(id);
        } else if (t === "phrase-added") s.phrases.set(ev.key, { defaultValue: ev.defaultValue, translations: ev.translations || {} });
        else if (t === "phrase-removed" || t === "phrase-deleted") s.phrases.delete(ev.key);
        else if (t === "languages-modified") s.languages = ev.languages || [];
        else if (t === "module-added") s.modules.add(ev.name);
        else if (t === "module-removed" || t === "module-deleted") s.modules.delete(ev.name);
        else if (t === "output-variables-modified") s.outputs = stripLayout(ev);
        else if (t === "subworkflow-created") graph(ev.id);
        else if (t === "subworkflow-changed") { const sub = ev.event || {}; play(sub.type === "batch" ? sub.events : [sub], ev.id); }
      }
    }
    play(def && def.data, "main");
    for (const a of (def && def.assets) || []) s.assets.set(a.assetId, a.assetVersion);
    // a sub flow is named after the step that opens it
    for (const g of s.graphs.values()) for (const st of g.steps.values()) {
      (function find(v) {
        if (Array.isArray(v)) v.forEach(find);
        else if (v && typeof v === "object") { if (typeof v.subworkflowId === "string") s.subNames.set(v.subworkflowId, st.label || st.stepType); Object.values(v).forEach(find); }
      })(st.configuration);
    }
    return s;
  }

  function stripLayout(v) {
    if (Array.isArray(v)) return v.map(stripLayout);
    if (v && typeof v === "object") { const o = {}; for (const [k, x] of Object.entries(v)) if (!LAYOUT_KEYS.has(k)) o[k] = stripLayout(x); return o; }
    return v;
  }

  /* Leaf values of an object by path: {"command.commandText": "...", "controls[0].text": "..."}. */
  function flatten(v, path = "", out = new Map()) {
    if (Array.isArray(v)) { if (!v.length) out.set(path, "[]"); v.forEach((x, i) => flatten(x, `${path}[${i}]`, out)); }
    else if (v && typeof v === "object") {
      const keys = Object.keys(v).filter((k) => !LAYOUT_KEYS.has(k));
      if (!keys.length) out.set(path, "{}");
      for (const k of keys) flatten(v[k], path ? `${path}.${k}` : k, out);
    } else out.set(path, v);
    return out;
  }

  function fieldChanges(a, b) {
    const fa = flatten(a), fb = flatten(b), out = [];
    for (const k of new Set([...fa.keys(), ...fb.keys()])) {
      const x = fa.has(k) ? fa.get(k) : undefined, y = fb.has(k) ? fb.get(k) : undefined;
      if (x !== y) out.push({ path: k || "(value)", old: x, new: y });
    }
    return out.sort((p, q) => (p.path < q.path ? -1 : p.path > q.path ? 1 : 0));
  }

  // ---------------- line diff (longest common subsequence) ----------------
  function lineDiff(a, b) {
    const x = String(a ?? "").split(/\r?\n/), y = String(b ?? "").split(/\r?\n/);
    let p = 0; while (p < x.length && p < y.length && x[p] === y[p]) p++; // common head and tail keep the table small
    let q = 0; while (q < x.length - p && q < y.length - p && x[x.length - 1 - q] === y[y.length - 1 - q]) q++;
    const xm = x.slice(p, x.length - q), ym = y.slice(p, y.length - q), ops = x.slice(0, p).map((l) => [" ", l]);
    if (xm.length * ym.length > 4e6) { xm.forEach((l) => ops.push(["-", l])); ym.forEach((l) => ops.push(["+", l])); }
    else {
      const n = xm.length, m = ym.length, L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = xm[i] === ym[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
      let i = 0, j = 0;
      while (i < n && j < m) {
        if (xm[i] === ym[j]) { ops.push([" ", xm[i]]); i++; j++; }
        else if (L[i + 1][j] >= L[i][j + 1]) ops.push(["-", xm[i++]]);
        else ops.push(["+", ym[j++]]);
      }
      while (i < n) ops.push(["-", xm[i++]]);
      while (j < m) ops.push(["+", ym[j++]]);
    }
    x.slice(x.length - q).forEach((l) => ops.push([" ", l]));
    return ops;
  }

  // ---------------- comparison ----------------
  /* older and newer are designer JSON definitions; the result lists what changed going from older to newer. */
  function diffFlows(older, newer) {
    const A = flowState(older), B = flowState(newer);
    const r = { older: A, newer: B, steps: { added: [], removed: [], changed: [] }, arrows: { added: [], removed: [] },
      phrases: { added: [], removed: [], changed: [] }, languages: { added: [], removed: [] }, modules: { added: [], removed: [] },
      assets: { added: [], removed: [], changed: [] }, outputs: null };
    const stepName = (s, g, id) => { const st = s.graphs.get(g)?.steps.get(id); return st ? st.label || st.stepType : id; };
    for (const g of new Set([...A.graphs.keys(), ...B.graphs.keys()])) {
      const ga = A.graphs.get(g) || emptyGraph(), gb = B.graphs.get(g) || emptyGraph();
      const gname = g === "main" ? "Main flow" : `Sub flow: ${B.subNames.get(g) || A.subNames.get(g) || g}`;
      for (const [id, st] of gb.steps) {
        const old = ga.steps.get(id);
        if (!old) { r.steps.added.push({ graph: gname, step: st }); continue; }
        const fields = [];
        if (old.label !== st.label) fields.push({ path: "label", old: old.label, new: st.label });
        if (old.stepType !== st.stepType) fields.push({ path: "stepType", old: old.stepType, new: st.stepType });
        fields.push(...fieldChanges(old.configuration, st.configuration).map((f) => ({ ...f, path: `configuration.${f.path}` })));
        if (fields.length) r.steps.changed.push({ graph: gname, old, step: st, fields });
      }
      for (const [id, st] of ga.steps) if (!gb.steps.has(id)) r.steps.removed.push({ graph: gname, step: st });
      const akey = (a) => `${a.fromStep}>${a.toStep}>${a.arrowKind || ""}>${a.label || ""}`;
      const ka = new Map([...ga.arrows.values()].map((a) => [akey(a), a])), kb = new Map([...gb.arrows.values()].map((a) => [akey(a), a]));
      for (const [k, a] of kb) if (!ka.has(k)) r.arrows.added.push({ graph: gname, from: stepName(B, g, a.fromStep), to: stepName(B, g, a.toStep), kind: a.arrowKind, label: a.label });
      for (const [k, a] of ka) if (!kb.has(k)) r.arrows.removed.push({ graph: gname, from: stepName(A, g, a.fromStep), to: stepName(A, g, a.toStep), kind: a.arrowKind, label: a.label });
    }
    for (const [k, p] of B.phrases) {
      const o = A.phrases.get(k);
      if (!o) r.phrases.added.push({ key: k, phrase: p });
      else { const f = fieldChanges(o, p); if (f.length) r.phrases.changed.push({ key: k, fields: f }); }
    }
    for (const [k, p] of A.phrases) if (!B.phrases.has(k)) r.phrases.removed.push({ key: k, phrase: p });
    const setDiff = (x, y, out) => { for (const v of y) if (!x.has(v)) out.added.push(v); for (const v of x) if (!y.has(v)) out.removed.push(v); };
    setDiff(new Set(A.languages), new Set(B.languages), r.languages);
    setDiff(A.modules, B.modules, r.modules);
    for (const [id, v] of B.assets) { if (!A.assets.has(id)) r.assets.added.push({ id, version: v }); else if (A.assets.get(id) !== v) r.assets.changed.push({ id, old: A.assets.get(id), new: v }); }
    for (const [id, v] of A.assets) if (!B.assets.has(id)) r.assets.removed.push({ id, version: v });
    const fo = fieldChanges(A.outputs, B.outputs);
    if (fo.length) r.outputs = fo;
    r.total = r.steps.added.length + r.steps.removed.length + r.steps.changed.length + r.arrows.added.length + r.arrows.removed.length +
      r.phrases.added.length + r.phrases.removed.length + r.phrases.changed.length + r.languages.added.length + r.languages.removed.length +
      r.modules.added.length + r.modules.removed.length + r.assets.added.length + r.assets.removed.length + r.assets.changed.length + (r.outputs ? 1 : 0);
    return r;
  }

  // ---------------- HTML for the side panel ----------------
  const E = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const show = (v) => (v === undefined ? '<i class="muted">(none)</i>' : v === null ? '<i class="muted">empty</i>' : `<code>${E(v)}</code>`);
  const isLong = (v) => typeof v === "string" && (v.length > LONG_TEXT || v.includes("\n"));

  function linesHtml(ops) {
    const keep = ops.map((o, i) => o[0] !== " " || ops.slice(Math.max(0, i - 2), i + 3).some((x) => x[0] !== " "));
    let out = "", skipped = 0;
    ops.forEach(([op, line], i) => {
      if (!keep[i]) { skipped++; return; }
      if (skipped) { out += `<div class="dl skip">… ${skipped} unchanged line${skipped > 1 ? "s" : ""}</div>`; skipped = 0; }
      out += `<div class="dl ${op === "+" ? "add" : op === "-" ? "del" : ""}"><span>${op}</span>${E(line) || " "}</div>`;
    });
    if (skipped) out += `<div class="dl skip">… ${skipped} unchanged line${skipped > 1 ? "s" : ""}</div>`;
    return `<div class="dlines">${out}</div>`;
  }

  function fieldHtml(f) {
    if (isLong(f.old) || isLong(f.new)) return `<div class="df"><b>${E(f.path)}</b>${linesHtml(lineDiff(f.old, f.new))}</div>`;
    return `<div class="df"><b>${E(f.path)}</b>: ${show(f.old)} → ${show(f.new)}</div>`;
  }

  // Step type with the designer's own step icon (icons/steps/<type>.svg, taken from the designer) and its name ending in "step".
  const STEP_ICONS = new Set(["user", "machine", "script", "assignment", "decision", "assertion", "checkpoint", "table", "event", "notification", "split", "start", "end", "component", "module"]);
  const stepTypeName = (t) => { const s = String(t || "unknown"); return `${s.replace(/([A-Z])/g, " $1").replace(/(^|\s)\S/g, (c) => c.toUpperCase())} Step`; }; // "User Step", "Recovery Point Step"
  const stepType = (t) => `<span class="stype">${STEP_ICONS.has(t) ? `<img src="icons/steps/${t}.svg" alt="">` : ""}${E(stepTypeName(t))}</span>`;
  const stepLabel = (st) => `${E(st.label || "(no label)")} ${stepType(st.stepType)}`;
  const group = (title, cls, items) => (items.length ? `<h3>${title} <small>(${items.length})</small></h3>` + items.map((x) => `<div class="ditem ${cls}">${x}</div>`).join("") : "");

  /* opts: {older, newer} = {label, number, time} of each side; assets = [{name, type, change: "added"|"removed"|"changed", oldNo, newNo,
     changes, error}] (only assets that differ; when given it replaces the raw asset id list). */
  const shortTime = (t) => { const d = t ? new Date(t) : null; return d && !isNaN(d) ? d.toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : ""; };
  const initials = (name) => String(name || "").trim().split(/\s+/).filter(Boolean).map((w) => w[0]).filter((c, i, a) => i === 0 || i === a.length - 1).join("").toUpperCase();
  const sideHtml = (x) => {
    if (!x) return "";
    const no = x.number != null ? `v${x.number}` : x.label || "";
    const parts = [shortTime(x.time)].filter(Boolean).map(E);
    if (x.author) parts.push(`<span class="who" title="${E(x.author)}">${E(initials(x.author))}</span>`);
    return `${E(no)}${parts.length ? ` (${parts.join(", ")})` : ""}`;
  };
  function renderDiff(r, opts = {}) {
    const assetCount = opts.assets ? opts.assets.length : r.assets.added.length + r.assets.removed.length + r.assets.changed.length;
    const total = r.total - (r.assets.added.length + r.assets.removed.length + r.assets.changed.length) + assetCount;
    if (opts.nested) { opts = { ...opts, assets: [] }; } // inside an asset: its own steps, phrases, … only
    const head = opts.nested ? (total ? "" : '<p class="muted">No changes inside.</p>') : `<p class="dsum"><b>${total} change${total === 1 ? "" : "s"}</b>` + (opts.older || opts.newer ? ` · ${sideHtml(opts.older)} → ${sideHtml(opts.newer)}` : "") + "</p>";
    if (!total) return head;
    const chips = `<div class="chips">` + [["steps added", r.steps.added.length, "add"], ["steps removed", r.steps.removed.length, "del"], ["steps changed", r.steps.changed.length, "chg"],
      ["arrows", r.arrows.added.length + r.arrows.removed.length, "chg"], ["phrases", r.phrases.added.length + r.phrases.removed.length + r.phrases.changed.length, "chg"]]
      .filter(([, n]) => n).map(([t, n, c]) => `<span class="stat d-${c}"><b>${n}</b> ${t}</span>`).join("") + "</div>";
    const arrow = (a) => `${E(a.from)} → ${E(a.to)}${a.kind && a.kind !== "sequence" ? ` <small>(${E(a.kind)})</small>` : ""}${a.label ? ` <small>“${E(a.label)}”</small>` : ""} <small class="muted">${E(a.graph)}</small>`;
    let html = head + chips;
    html += group("Steps added", "add", r.steps.added.map((x) => `${stepLabel(x.step)} <small class="muted">${E(x.graph)}</small>`));
    html += group("Steps removed", "del", r.steps.removed.map((x) => `${stepLabel(x.step)} <small class="muted">${E(x.graph)}</small>`));
    html += group("Steps changed", "chg", r.steps.changed.map((x) => `<details><summary>${stepLabel(x.step)} <small class="muted">${E(x.graph)} · ${x.fields.length} change${x.fields.length > 1 ? "s" : ""}</small></summary>${x.fields.map(fieldHtml).join("")}</details>`));
    html += group("Arrows added", "add", r.arrows.added.map(arrow));
    html += group("Arrows removed", "del", r.arrows.removed.map(arrow));
    html += group("Phrases added", "add", r.phrases.added.map((x) => `<code>${E(x.key)}</code> ${E(x.phrase.defaultValue || "")}`));
    html += group("Phrases removed", "del", r.phrases.removed.map((x) => `<code>${E(x.key)}</code> ${E(x.phrase.defaultValue || "")}`));
    html += group("Phrases changed", "chg", r.phrases.changed.map((x) => `<code>${E(x.key)}</code>${x.fields.map(fieldHtml).join("")}`));
    html += group("Languages", "chg", [...r.languages.added.map((l) => `+ ${E(l)}`), ...r.languages.removed.map((l) => `− ${E(l)}`)]);
    html += group("Modules", "chg", [...r.modules.added.map((l) => `+ ${E(l)}`), ...r.modules.removed.map((l) => `− ${E(l)}`)]);
    if (opts.assets) {
      const vno = (n, t, by) => sideHtml({ number: n, label: "?", time: t, author: by });
      const count = (a) => (a.error ? `<span class="muted">changes not loaded: ${E(a.error)}</span>` : a.changes == null ? "" : a.unit === "lines"
        ? `<span class="nw"><b>${a.changes}</b> line${a.changes === 1 ? "" : "s"} ${a.change === "changed" ? "changed" : a.change}</span>`
        : `<span class="nw"><b>${a.changes}</b> change${a.changes === 1 ? "" : "s"}</span>`);
      const line = (a) => `<b>${E(a.name)}</b> <span class="stype">${STEP_ICONS.has(a.type) ? `<img src="icons/steps/${a.type}.svg" alt="">` : ""}${E((a.type || "asset").replace(/^./, (c) => c.toUpperCase()))}</span> ` +
        (a.change === "added" ? `added ${vno(a.newNo, a.newTime, a.newBy)}` : a.change === "removed" ? `removed (was ${vno(a.oldNo, a.oldTime, a.oldBy)})` : `${vno(a.oldNo, a.oldTime, a.oldBy)} → ${vno(a.newNo, a.newTime, a.newBy)}`) +
        (count(a) ? ` · ${count(a)}` : "");
      html += group("Assets changed", "chg", opts.assets.map((a) => (a.detail ? `<details class="asset-d"><summary>${line(a)}</summary><div class="nested">${a.detail}</div></details>` : line(a))));
    } else html += group("Assets used", "chg", [...r.assets.added.map((a) => `+ <code>${E(a.id)}</code>`), ...r.assets.removed.map((a) => `− <code>${E(a.id)}</code>`),
      ...r.assets.changed.map((a) => `<code>${E(a.id)}</code> changed version`)]);
    if (r.outputs) html += `<h3>Output variables</h3>${r.outputs.map(fieldHtml).join("")}`;
    return html;
  }

  const api = { flowState, diffFlows, lineDiff, renderDiff, linesHtml, shortTime };
  global.NovacuraDiff = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
