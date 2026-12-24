/* Analysis of Novacura flow definitions: a JavaScript port of novacura_analysis.py (no API calls here).
 * Input: a tree of nodes {name, type, def (designer JSON) | source (module FlowScript), children[]}.
 * Output: per-asset metrics, the aggregate over unique assets and the APPs10 table (API functions, views and tables per flow and run-as user).
 * Format notes: novacura-flow-definition-format.md in the project. Keep this file in step with novacura_analysis.py. */
(function (global) {
  "use strict";

  const TEXT_KEYS = new Set(["text", "label", "title", "errorMessage", "largeText", "smallText", "largeRowText", "smallRowText", "rowText", "placeholder"]);
  const SQL_VIEW = /\b(?:FROM|JOIN|INSERT\s+INTO)\s+(?!\(|dual\b|table\b)(\{?[A-Za-z_][\w$]*\}?(?:\.[A-Za-z_][\w$]*)?)/gi;
  const SQL_NOT_OBJECT = /\b(?:EXTRACT|TRIM)\s*\([^()]*\)/gi; // EXTRACT(YEAR FROM x), TRIM(LEADING '0' FROM x): FROM is not a view here
  const SQL_CTE = /(?:\bWITH|,)\s*([A-Za-z_]\w*)\s+AS\s*\(/gi; // WITH name AS (...): name is a query, not a view
  const SQL_API = /\b([A-Za-z_]\w*_(?:API|CFP|RPI|SYS))\s*\.\s*([A-Za-z_]\w*)/gi; // IFS package calls inside FlowScript scripts
  // SQL: a package call is <Package>.<Function>, with or without arguments, where <Package> is not something the statement defines itself
  // (table/view alias, sub query alias, WITH name, PL/SQL variable or cursor). Not: a.b.c, x.y%TYPE, seq.NEXTVAL.
  const SQL_DOTTED = /(?<![\w$#.:])([A-Za-z_][\w$#]*)\s*\.\s*([A-Za-z_][\w$#]*)(?![\w$#]|\s*\.\s*[A-Za-z_])(\s*%)?/g;
  const SQL_LOCAL_NAMES = [
    /\b(?:FROM|JOIN|UPDATE|INTO)\s+(?!\()[\w$#.]+\s+(?:AS\s+)?([A-Za-z_]\w*)/gi, // view alias
    /,\s*[A-Za-z_][\w$#.]*\s+(?:AS\s+)?([A-Za-z_]\w*)\s*(?=,|\bWHERE\b|\bJOIN\b|\n?$)/gi, // FROM a x, b y
    /\)\s*(?:AS\s+)?([A-Za-z_]\w*)/gi, // (sub query) alias
    /^\s*([A-Za-z_]\w*)\s+(?:CONSTANT\s+)?[A-Za-z_][\w$#.%]*(?:\([^)]*\))?\s*(?:;|:=|NOT\b|DEFAULT\b)/gim, // PL/SQL variable
    /\b(?:CURSOR|FOR)\s+([A-Za-z_]\w*)\s+(?:IS|IN)\b/gi, // cursor, loop record
    SQL_CTE];
  const SQL_PSEUDO = new Set(["NEXTVAL", "CURRVAL"]);
  const SVC = /\/(main|int|b2b)\/ifsapplications\/(projection|entity)\/v\d+\/([\w.]+?)\.svc(?:\/([A-Za-z_]\w*))?/g;
  const IMPORT_SOURCE = /#importSource\(\s*"([^"]+)"/g;
  const PHRASE_REF = /Phrase\.([\p{L}\p{N}_]+)/gu;
  const HTTP_CALL = /\bHTTP\s*\.\s*\w+/;
  const SQL_COMMENT = /--[^\n]*|\/\*[\s\S]*?\*\//g;
  const APPS10_CONNECTORS = new Set(["Database.IFS10"]); // a flow with a step on one of these connectors is an APPs10 flow
  const DATA_SOURCE_STEPS = new Set(["machine", "script", "assignment", "table"]); // step types that can feed another step through a data (side) arrow
  const BUILTIN_OPEN = new Set(["Seq", "Math", "Text", "Date", "DateTime", "Json", "Xml", "Regex", "File", "Convert"]);
  const ANALYSED_TYPES = new Set(["application", "automation", "workflow", "component", "module"]);

  // ---------- small helpers (Python-like) ----------
  const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));
  const strip = (v) => str(v).trim();
  const findall = (re, text) => Array.from(str(text).matchAll(re), (m) => m[1]);
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const title = (s) => s.toLowerCase().replace(/(^|[^\p{L}])(\p{Ll})/gu, (_, a, b) => a + b.toUpperCase()); // Python str.title()
  const K = (...parts) => parts.join("\u0001"); // tuple key
  const unK = (k) => k.split("\u0001");

  class Counter extends Map {
    add(key, n = 1) { this.set(key, (this.get(key) || 0) + n); }
    update(other) { for (const [k, v] of other) this.add(k, v); }
    total() { let t = 0; for (const v of this.values()) t += v; return t; }
  }
  class SetMap extends Map {
    addTo(key, value) { if (!this.has(key)) this.set(key, new Set()); this.get(key).add(value); }
  }
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  function cmpTuple(a, b) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = cmp(a[i], b[i]); if (c) return c; }
    return a.length - b.length;
  }

  // ---------- difflib.SequenceMatcher (ratio, quick_ratio, real_quick_ratio) ----------
  function seqMatcher(a, b) {
    const n = b.length, b2j = new Map();
    for (let i = 0; i < n; i++) { const ch = b[i]; if (!b2j.has(ch)) b2j.set(ch, []); b2j.get(ch).push(i); }
    if (n >= 200) { // autojunk
      const ntest = Math.floor(n / 100) + 1;
      for (const [ch, idx] of [...b2j]) if (idx.length > ntest) b2j.delete(ch);
    }
    function longest(alo, ahi, blo, bhi) {
      let besti = alo, bestj = blo, bestsize = 0, j2len = new Map();
      for (let i = alo; i < ahi; i++) {
        const newj2len = new Map();
        for (const j of b2j.get(a[i]) || []) {
          if (j < blo) continue;
          if (j >= bhi) break;
          const k = (j2len.get(j - 1) || 0) + 1;
          newj2len.set(j, k);
          if (k > bestsize) { besti = i - k + 1; bestj = j - k + 1; bestsize = k; }
        }
        j2len = newj2len;
      }
      const isjunk = (ch) => !b2j.has(ch) && n >= 200 && b.includes(ch);
      while (besti > alo && bestj > blo && !isjunk(b[bestj - 1]) && a[besti - 1] === b[bestj - 1]) { besti--; bestj--; bestsize++; }
      while (besti + bestsize < ahi && bestj + bestsize < bhi && !isjunk(b[bestj + bestsize]) && a[besti + bestsize] === b[bestj + bestsize]) bestsize++;
      while (besti > alo && bestj > blo && isjunk(b[bestj - 1]) && a[besti - 1] === b[bestj - 1]) { besti--; bestj--; bestsize++; }
      while (besti + bestsize < ahi && bestj + bestsize < bhi && isjunk(b[bestj + bestsize]) && a[besti + bestsize] === b[bestj + bestsize]) bestsize++;
      return [besti, bestj, bestsize];
    }
    function matches() {
      let total = 0;
      const queue = [[0, a.length, 0, n]];
      while (queue.length) {
        const [alo, ahi, blo, bhi] = queue.pop();
        const [i, j, k] = longest(alo, ahi, blo, bhi);
        if (k) {
          total += k;
          if (alo < i && blo < j) queue.push([alo, i, blo, j]);
          if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
        }
      }
      return total;
    }
    const la = a.length, lb = n, ratio2 = (m) => (la + lb ? (2 * m) / (la + lb) : 1);
    return {
      realQuickRatio: () => ratio2(Math.min(la, lb)),
      quickRatio() {
        const avail = new Map(); let m = 0;
        for (const ch of b) avail.set(ch, (avail.get(ch) || 0) + 1);
        for (const ch of a) { const v = avail.get(ch) || 0; if (v > 0) m++; avail.set(ch, v - 1); }
        return ratio2(m);
      },
      ratio: () => ratio2(matches()),
    };
  }

  // ======================================== Tree ========================================
  function* walk(node) {
    yield node;
    for (const c of node.children) yield* walk(c);
  }

  function hashText(text) { // FNV-1a, stands in for the md5 of a module source
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, "0");
  }

  function nodeKey(node) {
    const d = node.def;
    return K(node.name, node.type, d ? str(d.headVersionId) : hashText(node.source || "") + (node.id ? `:${node.id}:${str(node.version)}` : "")); // modules can share a name (and a source)
  }

  // ======================================== Flow graph ========================================
  function collect(events, graph, graphs) {
    if (!graphs.has(graph)) graphs.set(graph, { steps: new Map(), arrows: [], annotations: [] });
    const g = graphs.get(graph);
    for (const ev of events || []) {
      const t = ev && ev.type;
      if (t === "batch") collect(ev.events || [], graph, graphs);
      else if (t === "step-created") g.steps.set(ev.id, ev);
      else if (t === "arrow-created") g.arrows.push(ev);
      else if (t === "annotation-created") g.annotations.push(ev);
      else if (t === "subworkflow-created") { if (!graphs.has(ev.id)) graphs.set(ev.id, { steps: new Map(), arrows: [], annotations: [] }); }
      else if (t === "subworkflow-changed") { const sub = ev.event || {}; collect(sub.events || [sub], ev.id, graphs); }
    }
  }

  function* findValues(obj, key) {
    if (Array.isArray(obj)) { for (const v of obj) yield* findValues(v, key); }
    else if (obj && typeof obj === "object") {
      for (const [k, v] of Object.entries(obj)) { if (k === key && typeof v === "string") yield v; yield* findValues(v, key); }
    }
  }

  function* translatable(obj) { // texts shown to the user inside a step configuration: [field, text]
    if (Array.isArray(obj)) { for (const v of obj) yield* translatable(v); }
    else if (obj && typeof obj === "object") {
      for (const [k, v] of Object.entries(obj)) { if (TEXT_KEYS.has(k) && typeof v === "string") yield [k, v]; else yield* translatable(v); }
    }
  }

  function isHardcoded(text) { // readable words outside {…} expressions and no phrase
    if (text.includes("{Phrase.")) return false;
    return /\p{L}{2,}/u.test(text.replace(/\{[^{}]*\}/g, ""));
  }

  // ======================================== Per-definition analysis ========================================
  function stepKind(step) {
    const cfg = step.configuration || {}, st = step.stepType;
    if (!Object.keys(cfg).length && st !== "start" && st !== "end") return [st, "not configured"];
    if (cfg.type === "machine-step-configuration") {
      const cmd = cfg.command || {};
      if (cmd.type === "database-command") return [st, `DB ${cmd.commandType || "?"}`];
      return [st, cmd.type === "email-command" ? "Email" : `command ${cmd.type}`];
    }
    if (cfg.type === "script-step-configuration") return [st, `Script (${(cfg.connector || {}).type || "no connector"})`];
    return [st, ""];
  }

  const TAG_LABELS = { user: "User", assignment: "Assignment", decision: "Decision", assertion: "Assertion", checkpoint: "Checkpoint", script: "Script", db: "Machine DB", email: "Machine email" };
  const TAG_COLORS = { user: "#0A68FF", assignment: "#5c6bc0", decision: "#8e24aa", assertion: "#00897b", checkpoint: "#ef6c00", script: "#7cb342", "script:Http.Rest": "#2e7d32", "script:FileSystem": "#558b2f", db: "#141635", email: "#d81b60" };
  const TAG_ORDER = ["user", "assignment", "decision", "assertion", "checkpoint", "script", "db", "email"];
  const CONNECTOR_NAMES = { "Http.Rest": "REST", FileSystem: "File System" };
  const tagLabel = (key) => key.startsWith("script:") ? "Script " + (CONNECTOR_NAMES[key.slice(7)] || key.slice(7)) : TAG_LABELS[key] || key.charAt(0).toUpperCase() + key.slice(1).toLowerCase();
  const tagColor = (key) => TAG_COLORS[key] || (key.startsWith("script:") ? "#2e7d32" : "#888");
  function tagSortKey(key) { const base = key.split(":")[0], i = TAG_ORDER.indexOf(base); return [i >= 0 ? i : 99, key]; }
  const sortTags = (keys) => [...keys].sort((a, b) => cmpTuple(tagSortKey(a), tagSortKey(b)));

  function stepTag(step) { // user, assignment, decision, assertion, checkpoint, script, script:<connector type>, db, email; null for the rest
    const cfg = step.configuration || {};
    if (cfg.type === "script-step-configuration") { const con = (cfg.connector || {}).type; return con ? `script:${con}` : "script"; }
    if (cfg.type === "machine-step-configuration") return { "database-command": "db", "email-command": "email" }[(cfg.command || {}).type] || null;
    return ["user", "assignment", "decision", "assertion", "checkpoint"].includes(step.stepType) ? step.stepType : null;
  }

  function analyzeDefinition(d, moduleNames = new Set(), opts = {}) {
    const graphs = new Map();
    collect(d.data || [], "main", graphs);
    const r = {
      counts: new Counter(), machine: new Counter(), connectors: new Counter(), issues: [], unconnected: 0, unconnected_steps: [],
      phrase_use: new Map(), tags: new Counter(), steps: 0, views: new SetMap(), apis: new SetMap(), projections: new Map(), module_calls: new Map(), module_opened: new Set(), opened_steps: new Map(),
      direct_http: 0, module_scripts: 0, phrases: new Map(), phrase_refs: new Set(), hardcoded: [], languages: [], subworkflows: graphs.size - 1,
      api_calls: new Counter(), apps10: false,
      modules: [...new Set((d.data || []).filter((e) => e && e.type === "module-added").map((e) => e.name))].sort(),
    };
    // sid, gid, item_ids: which step (and graph) an issue is on, for links to the designer; not part of the Python output (test/js_results.js drops them)
    const graphOf = new Map();
    for (const [gid, g] of graphs) for (const id of g.steps.keys()) graphOf.set(id, gid);
    Object.defineProperty(r, "graphOf", { value: graphOf, enumerable: false });
    const issue = (sev, step, msg) => r.issues.push({ sev, step: step.label || step.stepType, kind: step.stepType, tag: stepTag(step) || step.stepType, msg, n: 1, sid: step.id, gid: graphOf.get(step.id) });
    const unconnectedIds = [];

    const connected = [];
    const subRefs = new Set(findValues(d.data || [], "subworkflowId"));
    for (const [gid, g] of graphs) {
      const steps = g.steps, flow = g.arrows.filter((a) => a.arrowKind === "sequence");
      const out = new Map(), ids = new Set(g.arrows.map((a) => a.id)), data = new Map();
      const push = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
      for (const a of flow) push(out, a.fromStep, a.toStep);
      for (const a of g.arrows) if (a.arrowKind === "data") { push(data, a.fromStep, a.toStep); push(data, a.toStep, a.fromStep); } // a step that feeds a connected step with data runs too
      const starts = [...steps.values()].filter((s) => s.stepType === "start");
      const seen = new Set(), inputs = new Map();
      for (const a of g.arrows) push(inputs, a.toStep, a.fromStep);
      let todo = starts.map((s) => s.id);
      while (todo.length) {
        const n = todo.pop();
        if (!seen.has(n)) { seen.add(n); todo.push(...(out.get(n) || []), ...(data.get(n) || [])); }
        if (!todo.length) { // a machine, script, assignment or table step whose arrow points to a reached step and that has no arrow into it except from
          // other such steps feeds it with data (a side arrow, stored as a sequence arrow): it is reached too, and so is its own side chain
          todo = [...steps].filter(([i, st]) => !seen.has(i) && DATA_SOURCE_STEPS.has(st.stepType) && (out.get(i) || []).some((t) => seen.has(t))
            && (inputs.get(i) || []).every((f) => DATA_SOURCE_STEPS.has((steps.get(f) || {}).stepType))).map(([i]) => i);
        }
      }
      const where = gid === "main" ? "" : " (sub flow)";
      if (gid !== "main" && !subRefs.has(gid)) r.issues.push({ sev: "warning", step: "sub flow", kind: "subworkflow", tag: null, msg: "Sub flow is not referenced by any control", n: 1, gid });
      if (!starts.length && steps.size) r.issues.push({ sev: "error", step: "flow" + where, kind: "start", tag: null, msg: "No start step", n: 1, gid });
      if (steps.size && ![...steps.values()].some((s) => s.stepType === "end") && gid === "main") r.issues.push({ sev: "warning", step: "flow", kind: "end", tag: null, msg: "No end step", n: 1 });
      for (const s of steps.values()) {
        r.steps += 1;
        if (s.stepType !== "start" && !seen.has(s.id) && starts.length) { // detached steps are not part of the analysis
          if (moduleNames.size) scanModuleUse(s, s.configuration || {}, r, moduleNames, true); // its module calls are listed too, greyed out at the bottom (also for work in progress)
          if (opts.uncommitted && opts.uncommitted.has(s.id)) continue; // added since the last commit and not connected yet: work in progress, not reported
          r.unconnected += 1;
          r.unconnected_steps.push([s.label || s.stepType, stepTag(s) || s.stepType]);
          unconnectedIds.push([s.id, gid]);
          continue;
        }
        connected.push(s);
        const [group, detail] = stepKind(s);
        r.counts.add(group);
        if (group === "machine") r.machine.add(detail);
        const tag = stepTag(s);
        if (tag) r.tags.add(tag);
        const feedsData = g.arrows.some((a) => a.arrowKind === "data" && a.fromStep === s.id); // a data arrow step hands its result on by data, no sequence arrow needed
        if (s.stepType !== "end" && seen.has(s.id) && !feedsData && !(out.get(s.id) || []).length) issue("warning", s, `Dead end: no outgoing connection${where}`);
        analyzeStep(s, r, issue, ids, moduleNames, opts);
      }
    }

    for (const ev of d.data || []) {
      if (!ev) continue;
      if (ev.type === "languages-modified") r.languages = ev.languages || [];
      else if (ev.type === "phrase-added") r.phrases.set(ev.key, ev);
    }
    for (const s of connected) { // phrases are checked against connected steps only
      const cfg = s.configuration || {}, tag = stepTag(s) || s.stepType;
      for (const key of new Set(findall(PHRASE_REF, JSON.stringify(cfg)))) { // any text, expression or script of the step may use a phrase
        r.phrase_refs.add(key);
        if (!r.phrase_use.has(key)) r.phrase_use.set(key, []);
        r.phrase_use.get(key).push([s.label || s.stepType, tag]);
      }
      if (cfg.type !== "decision-step-configuration") { // route labels are design-time names
        for (const [field, text] of translatable(cfg)) if (isHardcoded(text)) r.hardcoded.push([s.label || s.stepType, tag, field, text.trim()]);
      }
    }
    checkPhrases(r);
    if (r.unconnected) r.issues.push({ sev: "warning", step: "flow", kind: "flow", tag: null, msg: "Steps not connected to the start step", n: 1, count: r.unconnected, items: r.unconnected_steps, item_ids: unconnectedIds });
    return r;
  }

  const stepText = (cfg) => stepStrings(cfg).join("\n").replace(/\/\/[^\n]*/g, ""); // all texts of a step configuration, without comments
  const stepStrings = (v, out = []) => { if (typeof v === "string") out.push(v); else if (Array.isArray(v)) v.forEach((x) => stepStrings(x, out)); else if (v && typeof v === "object") Object.values(v).forEach((x) => stepStrings(x, out)); return out; };
  /* Module functions / sets used by a step, in any of its scripts, conditions and expressions: `Module.Name`; a module opened with `open Module` is called
     without its name, so the step text is kept to match the module's function names later (aggregate). */
  function scanModuleUse(s, cfg, r, moduleNames, off = false) {
    const text = stepStrings(cfg).join("\n").replace(/\/\/[^\n]*/g, "");
    const info = { id: s.id, gid: r.graphOf && r.graphOf.get(s.id), label: s.label || "step", stepType: s.stepType, off };
    for (const mod of moduleNames) {
      if (!text.includes(mod)) continue;
      for (const m of text.matchAll(new RegExp(`\\b${escapeRe(mod)}\\s*\\.\\s*([A-Za-z_]\\w*)`, "g"))) {
        if (!r.module_calls.has(mod)) r.module_calls.set(mod, new Map());
        const calls = r.module_calls.get(mod);
        if (!calls.has(m[1])) calls.set(m[1], new Map());
        const per = calls.get(m[1]);
        if (!per.has(s.id)) per.set(s.id, { ...info, n: 0 });
        per.get(s.id).n += 1;
      }
      if (new RegExp(`^\\s*open\\s+${escapeRe(mod)}\\b`, "mi").test(text)) {
        r.module_opened.add(mod);
        if (!r.opened_steps.has(mod)) r.opened_steps.set(mod, []);
        r.opened_steps.get(mod).push({ info, text });
      }
    }
  }

  function analyzeStep(s, r, issue, arrowIds, moduleNames, opts) {
    const cfg = s.configuration || {}, st = s.stepType, t = cfg.type;
    let con = (cfg.command || {}).connector || cfg.connector || {};
    if (moduleNames.size) scanModuleUse(s, cfg, r, moduleNames);
    r.apps10 = r.apps10 || APPS10_CONNECTORS.has(con.type);
    const runAs = t === "machine-step-configuration" ? strip((cfg.command || {}).runAsTemplate) || "(not set)" : "-";
    if (!Object.keys(cfg).length && st !== "start" && st !== "end") issue("error", s, "Step is not configured");
    else if (t === "machine-step-configuration") {
      const cmd = cfg.command || {};
      con = cmd.connector || {};
      r.connectors.add(`${con.name !== undefined ? con.name : "(none)"} [${con.type !== undefined ? con.type : "-"}]`);
      if (cmd.type === "database-command") {
        const sql = str(cmd.commandText);
        if (!Object.keys(con).length) issue("error", s, "Database step has no connector");
        if (!strip(cmd.runAsTemplate)) issue("error", s, "Database step has no run-as user");
        if (!sql.trim()) issue("error", s, "Database step has no command text");
        if (/select\s+\*/i.test(sql)) issue("warning", s, "SELECT * used");
        if (cmd.commandType !== "nonQuery" && !cfg.targetVariableName) issue("warning", s, "Query result is not stored in a variable");
        scanSql(sql, r, runAs, false, opts);
      } else if (cmd.type === "email-command") {
        if (!strip(cmd.to) || !strip(cmd.subject)) issue("warning", s, "Email step has no recipient or subject");
      }
    } else if (t === "script-step-configuration") {
      con = cfg.connector || {};
      const script = str(cfg.script);
      r.connectors.add(`${con.name !== undefined ? con.name : "(none)"} [${con.type !== undefined ? con.type : "-"}]`);
      const code = script.replace(/\/\/[^\n]*/g, "");
      const opens = new Set(findall(/^\s*open\s+(\w+)/gm, code));
      const usesModule = [...opens].some((o) => !BUILTIN_OPEN.has(o) && moduleNames.has(o)) || [...moduleNames].some((m) => new RegExp(`\\b${escapeRe(m)}\\.`).test(code));
      const direct = HTTP_CALL.test(code);
      if (!script.trim()) issue("error", s, "Script step is empty");
      if (usesModule) r.module_scripts += 1;
      if (direct) {
        if (con.type !== "Http.Rest") issue("warning", s, "HTTP call without an Http.Rest connector");
        if (!usesModule) { r.direct_http += 1; issue("warning", s, "Calls HTTP directly instead of a module function"); }
      } else if (con.type === "Http.Rest" && script.trim() && !usesModule) issue("warning", s, "Http.Rest connector but the script makes no HTTP call or module call");
      for (const m of script.matchAll(SVC)) {
        if (!r.projections.has(m[3])) r.projections.set(m[3], { direct: new Set(), module: new Set() });
        r.projections.get(m[3])[direct ? "direct" : "module"].add(s.label || "step");
        r.projections.get(m[3]).kind = m[2];
      }
      scanSql(script, r, runAs, true, opts);
      checkModuleConnector(s, code, con, moduleNames, opts, issue);
    } else if (t === "assertion-step-configuration") {
      if (!(cfg.conditions && Object.keys(cfg.conditions).length)) issue("warning", s, "Assertion has no conditions");
      if (!strip(cfg.errorMessage)) issue("warning", s, "Assertion has no error message");
    } else if (t === "assignment-step-configuration" && !(cfg.assignments && cfg.assignments.length)) issue("warning", s, "Assignment step assigns nothing");
    else if (t === "decision-step-configuration") {
      const routes = cfg.routes || [];
      if (routes.length < 2) issue("warning", s, "Decision has fewer than two routes");
      if (routes.some((rt) => !arrowIds.has(rt.arrowId))) issue("warning", s, "Decision route is not connected");
    } else if (t === "user-step-configuration" && !(cfg.buttons && cfg.buttons.length)) issue("warning", s, "User step has no buttons");
    else if (t === "component-step-configuration" && !cfg.componentId) issue("error", s, "Component step has no component");
  }

  /* A script that calls a module function making an HTTP call needs a REST connector: IFS modules (they import an IFS projection / entity) are an error,
     other modules a warning. opts.moduleInfo: module name -> analyzeModule result. Functions without an HTTP call (Custom) need none. */
  function checkModuleConnector(s, code, con, moduleNames, opts, issue) {
    const infos = opts.moduleInfo;
    if (!infos || con.type === "Http.Rest") return;
    const opened = new Set(findall(/^\s*open\s+(\w+)/gm, code));
    for (const mod of moduleNames) {
      const info = infos.get(mod);
      if (!info || !info.kinds) continue;
      const names = Object.keys(info.kinds).filter((f) => new RegExp(opened.has(mod) ? `\\b${escapeRe(f)}\\b` : `\\b${escapeRe(mod)}\\s*\\.\\s*${escapeRe(f)}\\b`).test(code));
      const http = names.filter((f) => info.kinds[f] !== "Custom");
      if (!http.length) continue;
      const ifs = (info.imports || []).some((u) => /\/(projection|entity)\//.test(u));
      issue(ifs ? "error" : "warning", s, ifs ? `Uses IFS module ${mod} (${http.slice(0, 3).join(", ")}${http.length > 3 ? ", …" : ""}) but no IFS (Http.Rest) connector is selected`
        : `Uses module ${mod} (${http.slice(0, 3).join(", ")}${http.length > 3 ? ", …" : ""}) which makes HTTP calls, but no Http.Rest connector is selected`);
    }
  }

  /* Views, tables and package function calls in SQL (or package calls in a script); each use is also counted in
     r.api_calls under (run as, "API" | "View" | "Table", object, function). */
  function scanSql(text, r, runAs, scripts = false, opts = {}) {
    let clean = str(text).replace(/'(?:[^']|'')*'/g, "''").replace(SQL_COMMENT, " "); // calls in strings and comments are not made
    let calls;
    if (scripts) calls = Array.from(clean.matchAll(SQL_API), (m) => [m[1], m[2]]);
    else {
      clean = clean.replace(/"[^"]*"/g, '""').replace(/(?:\{[^{}]*\}|\bIFSAPP)\s*\.\s*/gi, "").replace(/\{[^{}]*\}/g, " "); // schema, flow variables
      const sql = clean.replace(SQL_NOT_OBJECT, " ");
      const objects = Array.from(sql.matchAll(SQL_VIEW), (m) => m[1].toUpperCase());
      const local = new Set(SQL_LOCAL_NAMES.flatMap((rx) => findall(rx, clean).map((n) => n.toUpperCase())));
      for (const view of objects) {
        if (!local.has(view)) {
          r.views.addTo(view, "sql");
          r.api_calls.add(K(runAs, view.endsWith("_TAB") ? "Table" : "View", view, "")); // IFS tables end in _TAB
        }
      }
      const objSet = new Set(objects);
      calls = Array.from(clean.matchAll(SQL_DOTTED)).filter((m) => !m[3] && !SQL_PSEUDO.has(m[2].toUpperCase()) && !local.has(m[1].toUpperCase()) && !objSet.has(m[1].toUpperCase())).map((m) => [m[1], m[2]]);
    }
    for (const [pkg, fn0] of calls) {
      const api = pkg.toUpperCase(), fn = title(fn0);
      if (opts.ignoreSys && api.endsWith("_SYS")) continue; // IFS framework packages (Client_SYS, Error_SYS, …)
      r.apis.addTo(api, fn);
      r.api_calls.add(K(runAs, "API", api, fn));
    }
  }

  const normalize = (text) => str(text).replace(/\{[^{}]*\}/g, "#").toLowerCase().replace(/[^\p{L}\p{N}\p{M}_#]+/gu, " ").replace(/\s+/g, " ").trim();

  function similarPhrases(phrases) { // groups of phrases with the same or nearly the same default text
    const byText = new Map();
    for (const [k, ev] of phrases) {
      const n = normalize(ev.defaultValue);
      if (n.replace(/^[# ]+|[# ]+$/g, "")) { if (!byText.has(n)) byText.set(n, []); byText.get(n).push(k); }
    }
    const dv = (k) => str(phrases.get(k).defaultValue);
    const groups = [...byText.values()].filter((keys) => keys.length > 1).map((keys) => ({ kind: "same", items: keys.map((k) => [k, dv(k)]) }));
    const texts = [...byText].filter(([t, keys]) => keys.length === 1 && t.length > 3).map(([t]) => t);
    const parent = new Map(texts.map((t) => [t, t]));
    const find = (t) => { while (parent.get(t) !== t) t = parent.get(t); return t; };
    if (texts.length <= 600) {
      for (let i = 0; i < texts.length; i++) {
        for (let j = i + 1; j < texts.length; j++) {
          const a = texts[i], b = texts[j];
          if (Math.abs(a.length - b.length) > 0.15 * Math.max(a.length, b.length)) continue;
          const sm = seqMatcher(a, b);
          if (sm.realQuickRatio() >= 0.9 && sm.quickRatio() >= 0.9 && sm.ratio() >= 0.9) parent.set(find(a), find(b));
        }
      }
    }
    const clusters = new Map();
    for (const t of texts) { const root = find(t); if (!clusters.has(root)) clusters.set(root, []); clusters.get(root).push(byText.get(t)[0]); }
    for (const keys of clusters.values()) if (keys.length > 1) groups.push({ kind: "similar", items: keys.map((k) => [k, dv(k)]) });
    return groups;
  }

  function checkPhrases(r) {
    const langs = r.languages;
    const tr = (ev, l) => (ev.translations || {})[l];
    r.missing_detail = [...r.phrases].filter(([, ev]) => langs.some((l) => !tr(ev, l))).map(([k, ev]) => [k, str(ev.defaultValue), langs.filter((l) => !tr(ev, l))]);
    r.missing = r.missing_detail.map((x) => x[0]);
    r.unused = [...r.phrases.keys()].filter((k) => !r.phrase_refs.has(k)).sort();
    r.similar = similarPhrases(r.phrases);
  }

  /* What each function / set of a module does to IFS: Read (GET, sets), Create (POST), Update (PATCH / PUT) or Delete, from the HTTP call in its body;
     a body without one falls back to the name (…_Create, …_Update, …_Delete), else Custom (a function with no HTTP call). */
  function memberKinds(code) {
    const kinds = {}, chunks = [];
    for (const line of code.replace(/\r\n?/g, "\n").split("\n")) {
      const m = /^[ \t]*(?:private\s+)?(?:function|let)\s+([A-Za-z_]\w*)/.exec(line);
      if (m) chunks.push({ name: m[1], text: "", isLet: /\blet\s/.test(line) });
      if (chunks.length) chunks[chunks.length - 1].text += line + "\n";
    }
    for (const c of chunks) {
      kinds[c.name] = /\bDeleteResponse/.test(c.text) ? "Delete" : /\b(Patch|Put)Response/.test(c.text) ? "Update" : /\bPostResponse/.test(c.text) ? "Create"
        : /_Delete\b/.test(c.name) ? "Delete" : /_(Update|Patch)\b/.test(c.name) ? "Update" : /_Create\b/.test(c.name) ? "Create"
        : c.isLet || /\bGetResponse/.test(c.text) ? "Read" : "Custom"; // no HTTP call: a custom function that only calls other functions or computes
    }
    return kinds;
  }

  function analyzeModule(source) { // functions, imported projections, version of a FlowScript module source
    source = str(source);
    const code = source.replace(/\/\/[^\n]*/g, "");
    const ver = /IFS Cloud\s+([\d.]+)(?:\s*\(([\d.]+)\))?/.exec(source.slice(0, 1500));
    const r = { functions: [...new Set([...findall(/\bfunction\s+(\w+)/g, code), ...findall(/^[ \t]*(?:private\s+)?let\s+(\w+)/gm, code)])], // functions and the sets / values the module declares
      projections: new Set(), kinds: memberKinds(code), sets: findall(/^[ \t]*(?:private\s+)?let\s+(\w+)/gm, code), imports: findall(IMPORT_SOURCE, source), version: ver ? ver[2] || ver[1] : "" };
    r.projectionKinds = {}; // name -> "projection" | "entity", from the .../projection/... or .../entity/... part of the import URL
    for (const imp of r.imports) { SVC.lastIndex = 0; const m = new RegExp(SVC.source).exec(imp); r.projections.add(m ? m[3] : imp); if (m) r.projectionKinds[m[3]] = m[2]; }
    return r;
  }

  /* A module or component under a flow (or component) that none of its steps uses is marked node.unused: a module is used by `Name.…` or `open Name`
     in a step, a component by its id in a step. Assets that no application uses at all are marked by the tree loader (tree.js). */
  /* Modules with the same name under one flow: `Name.Fn` means the one that declares Fn. True when fn belongs to another one than c. */
  const namesakes = (c, siblings) => siblings.filter((s) => s !== c && s.type === "module" && s.name === c.name && s.info);
  const isNamesakes = (c, fn, siblings) => !!c.info && !c.info.functions.includes(fn) && namesakes(c, siblings).some((s) => s.info.functions.includes(fn));

  function markUnused(n) {
    if (!n.def || !n.children.some((c) => (c.type === "module" || c.type === "component") && !c.error)) return;
    const texts = (n.def.data || []).filter((e) => e && e.type === "step-created").map((e) => stepStrings(e.configuration).join("\n").replace(/\/\/[^\n]*/g, "")).join("\n");
    for (const c of n.children) {
      if (c.unused || c.error) continue;
      if (c.missing && n.children.some((s) => s !== c && s.type === "module" && s.name === c.name && !s.missing)) c.unused = true; // the name means the one that exists
      else if (c.type === "module") {
        c.unused = !new RegExp(`\\b${escapeRe(c.name)}\\s*\\.|^\\s*open\\s+${escapeRe(c.name)}\\b`, "mi").test(texts);
        if (!c.unused && namesakes(c, n.children).length && !new RegExp(`^\\s*open\\s+${escapeRe(c.name)}\\b`, "mi").test(texts)) {
          const fns = findall(new RegExp(`\\b${escapeRe(c.name)}\\s*\\.\\s*([A-Za-z_]\\w*)`, "g"), texts);
          c.unused = fns.length > 0 && fns.every((fn) => isNamesakes(c, fn, n.children));
        }
      }
      else if (c.type === "component") c.unused = !(c.id && texts.includes(c.id));
    }
  }

  // ======================================== Whole tree ========================================
  /* opts.ignoreSys: leave out calls to *_SYS packages. */
  function analyzeTree(root, opts = {}) { // attach node.metrics to every node (cached per unique asset); returns {unique, modules, nodes}
    const nodes = [...walk(root)];
    const modules = new Set(nodes.filter((n) => n.type === "module").map((n) => n.name));
    for (const n of nodes) if (n.def) for (const e of n.def.data || []) if (e && e.type === "module-added") modules.add(e.name);
    for (const n of nodes) for (const c of n.children) c.parent = n;
    const moduleInfo = new Map(), infos = new Map(), ids = new Map(); // ids: module name -> id -> place
    for (const n of nodes) {
      if (n.type !== "module") continue;
      if (n.id) { if (!ids.has(n.name)) ids.set(n.name, new Map()); ids.get(n.name).set(n.id, n.place || ""); }
      if (n.source == null) continue;
      const k = nodeKey(n);
      if (!infos.has(k)) infos.set(k, analyzeModule(n.source));
      Object.defineProperty(n, "info", { value: infos.get(k), enumerable: false, configurable: true });
      if (!moduleInfo.has(n.name)) moduleInfo.set(n.name, n.info);
    }
    for (const n of nodes) { // different modules with the same name: say where each one is from, and its id when that is the same too
      const same = n.type === "module" && ids.get(n.name);
      if (same && same.size > 1 && n.id) n.apart = [n.place, [...same.values()].filter((p) => p === (n.place || "")).length > 1 ? `id ${n.id.slice(0, 8)}` : ""].filter(Boolean).join(", ");
    }
    const infoFor = (n) => { // the modules this flow uses itself, before one of the same name elsewhere
      const own = new Map();
      for (const c of n.children) if (c.info) { const o = own.get(c.name); own.set(c.name, o ? { ...o, kinds: { ...o.kinds, ...c.info.kinds }, imports: [...o.imports, ...c.info.imports] } : c.info); }
      return new Map([...moduleInfo, ...own]);
    };
    for (const n of nodes) markUnused(n); // modules and components a flow lists but no step uses
    const cache = new Map(), unique = [];
    for (const n of nodes) {
      if (!ANALYSED_TYPES.has(n.type) || (!n.def && n.source == null)) { n.metrics = null; continue; } // root, pages, phrasebooks
      const k = nodeKey(n);
      if (!cache.has(k)) { cache.set(k, n.def ? analyzeDefinition(n.def, modules, { ...opts, moduleInfo: infoFor(n), ...(n.uncommitted ? { uncommitted: new Set(n.uncommitted) } : {}) }) : n.info); unique.push([n, cache.get(k)]); }
      n.metrics = cache.get(k);
    }
    return { unique, modules, nodes };
  }

  /* "v7", or the start of the version id when the Hub gave no number; "" for a module without a version. */
  const moduleVersion = (n) => (n.number ? `v${n.number}` : n.version ? `version ${String(n.version).slice(0, 8)}` : "");
  const moduleName = (n) => n.name + (n.apart ? ` (${n.apart})` : "");

  /* projections: one entry per projection, module and IFS version (modules can share a name or a projection): key -> {name, version (IFS),
     module, users, versions: user -> module versions, calls, kinds, entity, opened}. */
  /* missing: module (id, or name when it was never added) -> {name, sameName, notAdded, users, calls: as in projections, opened: user -> steps}. */
  function addMissing(missing, n, parent) {
    const key = n.id || n.name, user = flowKey(parent), m = parent.metrics;
    if (!missing.has(key)) missing.set(key, { name: n.name, sameName: !!n.sameName, elsewhere: n.elsewhere || "", notAdded: !!n.notAdded, users: new Set(), calls: new Map(), opened: new Map() });
    const entry = missing.get(key);
    entry.users.add(user);
    if (n.unused) return;
    const fns = new Map([...(m.module_calls.get(n.name) || [])].filter(([fn]) => fn !== "svc")); // …Handling.svc is an address, not a call
    if (fns.size) entry.calls.set(user, { id: parent.id, def: parent.def, fns });
    if (m.opened_steps.has(n.name)) entry.opened.set(user, m.opened_steps.get(n.name).map((s) => s.info));
  }
  const flowKey = (n) => K(n.name, n.type, n.id || ""); // a user of a projection or module: flows in different packages can share a name
  function aggregate(unique, nodes = []) {
    const moduleIds = new Set(), seen = new Set();
    const a = { flows: 0, modules: 0, steps: 0, counts: new Counter(), machine: new Counter(), connectors: new Counter(), views: new SetMap(), apis: new SetMap(),
      unconnected: 0, direct_http: 0, module_scripts: 0, errors: 0, warnings: 0, hardcoded: 0, phrases: 0, projections: new Map(), missing: new Map(), unchecked: new Map(), other_modules: new SetMap(), directEntities: new Map() };
    for (const [n, m] of unique) {
      if (n.type === "module") { moduleIds.add(n.id || nodeKey(n)); continue; }
      a.flows += 1;
      for (const k of ["steps", "unconnected", "direct_http", "module_scripts"]) a[k] += m[k];
      for (const k of ["counts", "machine", "connectors"]) a[k].update(m[k]);
      for (const k of ["views", "apis"]) for (const name of m[k].keys()) a[k].addTo(name, K(n.name, n.type));
      for (const i of m.issues) { if (i.sev === "error") a.errors += i.n; else if (i.sev === "warning") a.warnings += i.n; }
      a.hardcoded += m.hardcoded.length;
      for (const [p, v] of m.projections) if (v.kind === "entity") { if (!a.directEntities.has(p)) a.directEntities.set(p, new Set()); a.directEntities.get(p).add(flowKey(n)); } // called straight from a script
      a.phrases += m.phrases.size;
    }
    for (const n of nodes) { // modules belong to the apps/components that use them
      const parent = n.parent;
      if (n.modulesUnchecked) a.unchecked.set(flowKey(n), n.modulesUnchecked); // flow -> why its modules could not be checked
      if (n.missing && parent && parent.metrics && !(n.metrics && n.metrics.projections.size)) { addMissing(a.missing, n, parent); continue; } // with a source it is with the projections, marked
      if (n.type === "module" && n.metrics && parent && !["root", "unknown", "module"].includes(parent.type)) {
        const user = flowKey(parent), once = K(nodeKey(parent), nodeKey(n));
        const again = seen.has(once); // a component used in several places is in the tree several times
        seen.add(once);
        if (n.metrics.projections.size) {
          for (const p of n.metrics.projections) {
            const key = K(p, n.id || n.name, n.metrics.version);
            if (!a.projections.has(key)) a.projections.set(key, { name: p, version: n.metrics.version, module: moduleName(n), users: new Set(), versions: new SetMap(), notFound: new Set(), calls: new Map(), kinds: new Map() });
            const entry = a.projections.get(key);
            if (n.missing) { entry.notFound.add(user); entry.elsewhere = n.elsewhere; entry.sameName = n.sameName; }
            if (again) continue;
            if (moduleVersion(n)) entry.versions.addTo(user, moduleVersion(n));
            for (const [fn, k] of Object.entries(n.metrics.kinds || {})) entry.kinds.set(fn, k);
            if (n.metrics.projectionKinds && n.metrics.projectionKinds[p] === "entity") entry.entity = true;
            entry.users.add(user);
            const used = parent.metrics && parent.metrics.module_calls && parent.metrics.module_calls.get(n.name); // which function / set is used in which step
            if (used) {
              if (!entry.calls.has(user)) entry.calls.set(user, { id: parent.id, def: parent.def, fns: new Map() });
              const mine = entry.calls.get(user).fns;
              for (const [fn, steps] of used) { if (isNamesakes(n, fn, parent.children)) continue; if (!mine.has(fn)) mine.set(fn, new Map()); for (const [sid, st] of steps) mine.get(fn).set(sid, { ...st }); }
            }
            const steps = parent.metrics && parent.metrics.opened_steps && parent.metrics.opened_steps.get(n.name); // opened modules: match their function names in the step text
            if (steps && n.metrics.functions) {
              if (!entry.calls.has(user)) entry.calls.set(user, { id: parent.id, def: parent.def, fns: new Map() });
              const mine = entry.calls.get(user).fns;
              for (const fn of n.metrics.functions) {
                const rx = new RegExp(`(?<![\\w.])${escapeRe(fn)}\\b`);
                for (const { info, text } of steps) { const hits = (text.match(new RegExp(rx.source, "g")) || []).length; if (hits) { if (!mine.has(fn)) mine.set(fn, new Map()); const per = mine.get(fn); per.set(info.id, { ...info, n: (per.has(info.id) ? per.get(info.id).n : 0) + hits }); } }
              }
            }
            if (parent.metrics && parent.metrics.module_opened && parent.metrics.module_opened.has(n.name)) entry.opened = true; // called as a whole: usage per function unknown
          }
        } else a.other_modules.addTo(`${moduleName(n)} ${moduleVersion(n)}`.trim(), user);
      }
    }
    a.modules = moduleIds.size;
    return a;
  }
  const projectionCount = (a) => new Set([...a.projections.values()].map((e) => e.name)).size;

  // ======================================== APPs10 API functions, views and tables ========================================
  const API_HEADERS = ["Flow", "Flow type", "Run as", "Type", "Object", "Function", "Count"];
  const MODULE_HEADERS = ["IFS version", "Module", "Module version"]; // after the others, when there are IFS Cloud rows
  const moduleCells = (r) => [r[9] || "", (r[10] || "") + (r[13] ? " (not found)" : ""), r[11] || ""];
  const OBJECT_TYPES = { API: "#6a1b9a", View: "#00897b", Table: "#ef6c00", Read: "#1565c0", Create: "#2e7d32", Update: "#ef6c00", Delete: "#c62828", Custom: "#5f6b7a", "Not found": "#c62828" }; // order and tag colour
  const OBJECT_ORDER = Object.keys(OBJECT_TYPES);
  const CLOUD_KINDS = ["Read", "Create", "Update", "Delete", "Custom"];

  /* The entities (…/entity/… services) the flows use: [{ name, users: [flow keys] }]. */
  function entityList(a) {
    const byName = new Map();
    const add = (name, users) => { if (!byName.has(name)) byName.set(name, new Set()); for (const u of users) byName.get(name).add(u); };
    for (const e of a.projections.values()) if (e.entity) add(e.name, e.users);
    for (const [name, users] of a.directEntities) add(name, users);
    return [...byName].map(([name, users]) => ({ name, users: [...users].map(unK) })).sort((x, y) => x.name.localeCompare(y.name));
  }

  /* IFS Cloud: one row per flow, projection and function / set it uses (counted over the whole flow), like the APPs10 rows; run-as is "cloud".
     After the entity flag: IFS version, module, module version, the id of the flow, and whether the module is not found. */
  function cloudRows(res) {
    const rows = [], a = aggregate(res.unique, res.nodes);
    for (const e of a.projections.values()) for (const [user, { fns }] of e.calls) {
      const from = [e.version || "", e.module, [...(e.versions.get(user) || [])].join(", ")], gone = e.notFound.has(user);
      const [name, type, id] = unK(user);
      for (const [fn, steps] of fns) {
        const sum = (off) => [...steps.values()].filter((st) => !!st.off === off).reduce((x, st) => x + (st.n || 1), 0);
        const on = sum(false), off = sum(true);
        if (on) rows.push([name, type, "cloud", e.kinds.get(fn) || "Read", e.name, fn, on, false, !!e.entity, ...from, id, gone]);
        if (off) rows.push([name, type, "cloud", e.kinds.get(fn) || "Read", e.name, fn, off, true, !!e.entity, ...from, id, gone]); // only in steps not connected to the main flow
      }
    }
    for (const e of a.missing.values()) for (const user of e.users) {
      const [name, type, id] = unK(user), add = (fn, n, off) => rows.push([name, type, "cloud", "Not found", e.name, fn, n, off, false, "", e.name, "", id, true]);
      const each = (fn, steps) => { for (const off of [false, true]) { const list = steps.filter((st) => !!st.off === off); if (list.length) add(fn, list.reduce((x, st) => x + (st.n || 1), 0), off); } };
      const c = e.calls.get(user), opened = e.opened.get(user);
      if (c) for (const [fn, steps] of c.fns) each(fn, [...steps.values()]);
      if (opened) each("", opened); // which functions it had is not known
      if (!c && !opened) add("", 0, false);
    }
    return rows;
  }

  function apiFunctionRows(unique, nodes) { // one row per flow, run-as user, API function / view / table, counted over the whole flow; APPs10 flows only
    const rows = [];
    for (const [n, m] of unique) if (n.type !== "module" && m.apps10) for (const [key, count] of m.api_calls) rows.push([n.name, n.type, ...unK(key), count]);
    if (nodes) rows.push(...cloudRows({ unique, nodes }));
    const sortKey = (x) => [x[0].toLowerCase(), x[1], x[12] || "", x[2].toLowerCase(), x[7] ? 1 : 0, OBJECT_ORDER.indexOf(x[3]), x[4], x[5], ...x.slice(9)];
    return rows.sort((a, b) => cmpTuple(sortKey(a), sortKey(b)));
  }

  function usageCounts(all) { // '12 APIs (30 functions), 8 views, 1 tables, 70 calls'
    const rows = all.filter((r) => r[3] !== "Not found"), gone = new Set(all.filter((r) => r[13]).map((r) => r[10])).size;
    if (gone) return [rows.length ? usageCounts(rows.map((r) => r.slice(0, 13))) : "", `${gone} module${gone === 1 ? "" : "s"} not found`].filter(Boolean).join(", ");
    const objects = Object.fromEntries(["API", "View", "Table"].map((t) => [t, new Set(rows.filter((r) => r[3] === t).map((r) => r[4]))]));
    const functions = new Set(rows.filter((r) => r[3] === "API").map((r) => K(r[4], r[5]))).size;
    const cloud = rows.filter((r) => CLOUD_KINDS.includes(r[3]));
    const cloudText = cloud.length ? `${new Set(cloud.map((r) => r[4])).size} projections (${CLOUD_KINDS.map((k) => [k, new Set(cloud.filter((r) => r[3] === k).map((r) => K(r[4], r[5]))).size]).filter(([, n]) => n).map(([k, n]) => `${n} ${k.toLowerCase()}`).join(", ")})` : "";
    const apps = `${objects.API.size} APIs (${functions} functions), ${objects.View.size} views, ${objects.Table.size} tables`;
    const calls = rows.reduce((x, r) => x + r[6], 0);
    return rows.some((r) => !CLOUD_KINDS.includes(r[3])) || !cloud.length ? `${apps}${cloudText ? ", " + cloudText : ""}, ${calls} calls` : `${cloudText}, ${calls} uses`;
  }

  function summaryText(res) {
    const a = aggregate(res.unique, res.nodes), rows = apiFunctionRows(res.unique, res.nodes);
    return `${a.flows} flows and ${a.modules} modules analysed (unique assets). ` +
      `Errors ${a.errors} | warnings ${a.warnings} | steps not connected ${a.unconnected} | script steps calling HTTP directly ${a.direct_http}\n` +
      `APPs10 flows ${new Set(rows.map((r) => K(r[0], r[1]))).size} | run-as users ${new Set(rows.map((r) => r[2])).size} | ${usageCounts(rows)}`;
  }

  const api = { stepText, analyzeTree, analyzeDefinition, analyzeModule, aggregate, flowKey, moduleVersion, projectionCount, MODULE_HEADERS, moduleCells, apiFunctionRows, entityList, usageCounts, summaryText, similarPhrases, nodeKey, walk,
    stepTag, hashText, tagLabel, tagColor, sortTags, API_HEADERS, OBJECT_TYPES, K, unK, cmpTuple, Counter, SetMap, seqMatcher };
  global.NovacuraAnalysis = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
