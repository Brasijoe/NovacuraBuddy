// Grouping of a Flow package's "Local Assets" for the package page (display only, GET only).
// load() reads the package's assets and each asset's used-by (Flow's own read-only lookup, the
// same one Commit Dependencies uses), build() sorts the assets into sections and a tree.
(function (global) {
  const PRODUCT = /^(application|page|automation)$/;
  const AUTOMATION = /^automation$/; // only an automation makes an asset an endpoint or a scheduled flow
  const SECTIONS = [
    { key: "endpoints", title: "Endpoints", hint: "Used by an automation that starts from a webhook (formerly machine flows)" },
    { key: "scheduled", title: "Scheduled", hint: "Only used by automations that start on a timer" },
    { key: "fragments", title: "Fragments", hint: "Used by other flows" },
    { key: "modules", title: "Modules", hint: "IFS and API modules" },
    { key: "unused", title: "Not used", hint: "Nothing references these" }
  ];
  const cache = new Map(); // "org/package" -> { at, data }
  const CACHE_MS = 5 * 60 * 1000;

  /** Timer events in a design (an automation that starts on a schedule): [{ interval, unit }]. */
  function timerEvents(designer) {
    const out = [];
    // The step configuration may be an object or a JSON string (escaped quotes): look at both forms.
    const text = JSON.stringify((designer && designer.data) || []).replace(/\\"/g, '"');
    for (const m of text.matchAll(/"triggerConfiguration"\s*:\s*(\{[^{}]*\})/g)) {
      try {
        const t = JSON.parse(m[1]);
        if (t && (t.interval !== undefined || t.cron || t.schedule || t.time || Object.keys(t).length)) out.push({ interval: t.interval, unit: t.unit || (t.cron ? "cron" : "") });
      } catch (e) { /* not a timer */ }
    }
    return out;
  }

  /** Reads the package's assets and who uses each one. Returns { assets, nodes, edges }:
   *  assets = [{ id, name, type }], nodes = id -> { id, name, type }, edges = [[userId, usedId]]. */
  async function load({ flowFetch, orgId, packageId, concurrency = 4, onProgress, force }) {
    const key = `${orgId}/${packageId}`;
    const hit = cache.get(key);
    if (!force && hit && Date.now() - hit.at < CACHE_MS) return hit.data;
    const base = `/admin/application/api/v2/organisations/${orgId}`;
    const res = await flowFetch(`${base}/packages/${packageId}/assets`);
    if (!res.ok) throw new Error(`Assets answered ${res.status}`);
    const assets = ((await res.json()) || []).map((a) => ({ id: a.id, name: a.name, type: a.type, description: a.description || "" }));
    const nodes = new Map(assets.map((a) => [a.id, a]));
    const edges = new Map(); // "user>used" -> [user, used]
    const walk = (node) => {
      if (!node || !node.id) return;
      if (!nodes.has(node.id)) nodes.set(node.id, { id: node.id, name: node.name, type: node.type });
      for (const c of node.consistsOf || []) {
        if (!c || !c.id) continue;
        edges.set(`${node.id}>${c.id}`, [node.id, c.id]);
        walk(c);
      }
    };
    let next = 0, done = 0;
    const worker = async () => {
      while (next < assets.length) {
        const a = assets[next++];
        try {
          const r = await flowFetch(`${base}/assets/${a.id}/used-by`);
          if (r.ok) { const list = await r.json(); if (Array.isArray(list)) list.forEach(walk); }
        } catch (e) { /* one asset failing leaves it without users; the page still works */ }
        if (onProgress) onProgress(++done, assets.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, assets.length) }, worker));
    // An automation starts from a webhook (endpoint) or from a Timer event in its design (scheduled):
    // the design is read (GET only) once per automation that uses a local asset.
    const autos = [...nodes.values()].filter((n) => n.type === "automation");
    let at = 0;
    const autoWorker = async () => {
      while (at < autos.length) {
        const n = autos[at++];
        try {
          const r = await flowFetch(`${base}/items/${n.id}/designer`);
          if (r.ok) {
            const d = await r.json();
            const t = timerEvents(d);
            n.timer = t.length ? t[0] : null;
            // what was seen, shown in the tree tag when no timer is found
            const txt = JSON.stringify((d && d.data) || []);
            n.diag = `${(d && d.data || []).length} events, ${(txt.match(/trigger/gi) || []).length}x trigger, ${(txt.match(/interval/gi) || []).length}x interval, ${(txt.match(/\"(?:cron|schedule|timer)[A-Za-z]*\"/gi) || []).slice(0, 3).join(" ")}`;
          } else n.diag = `designer answered ${r.status}`;
        } catch (e) { /* unknown: treated as not scheduled */ }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, autos.length) }, autoWorker));
    const data = { assets, nodes: [...nodes.values()], edges: [...edges.values()] };
    cache.set(key, { at: Date.now(), data });
    return data;
  }

  const byName = (a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: "base" });

  /** Sections for the grouped view: every asset exactly once. An asset used by an automation,
   *  automation is an endpoint (with the number of flows that also use it); one used only by
   *  other flows is a fragment; modules are always modules. */
  function build(data) {
    const type = new Map(data.nodes.map((n) => [n.id, n.type]));
    const timer = new Map(data.nodes.map((n) => [n.id, n.timer]));
    const users = new Map(); // asset id -> Set of user ids
    for (const [user, used] of data.edges) (users.get(used) || users.set(used, new Set()).get(used)).add(user);
    const sections = Object.fromEntries(SECTIONS.map((s) => [s.key, []]));
    for (const a of data.assets) {
      const u = [...(users.get(a.id) || [])];
      const products = u.filter((id) => AUTOMATION.test(type.get(id) || ""));
      const timed = products.filter((id) => timer.get(id));
      const flows = u.filter((id) => !AUTOMATION.test(type.get(id) || ""));
      const item = { ...a, usedByFlows: flows.length, usedByProducts: products.length };
      if (a.type === "module") { item.unused = !u.length; sections.modules.push(item); }
      else if (products.length && timed.length === products.length) sections.scheduled.push(item);
      else if (products.length) sections.endpoints.push(item);
      else if (flows.length) sections.fragments.push(item);
      else sections.unused.push(item);
    }
    for (const k of Object.keys(sections)) sections[k].sort(byName);
    return SECTIONS.map((s) => ({ ...s, items: sections[s.key] }));
  }

  /** The hierarchy: apps, pages and automations on top, below them what they use, level by
   *  level. An asset used in several places appears under each (a path never repeats an id, so
   *  a circular reference ends the branch). Assets nothing uses come last under "Not used". */
  function tree(data) {
    const info = new Map(data.nodes.map((n) => [n.id, n]));
    const children = new Map();
    const hasUser = new Set();
    for (const [user, used] of data.edges) {
      (children.get(user) || children.set(user, []).get(user)).push(used);
      hasUser.add(used);
    }
    const local = new Set(data.assets.map((a) => a.id));
    const grow = (id, path) => {
      const n = info.get(id) || { id, name: id, type: "" };
      const kids = (children.get(id) || []).filter((k) => !path.has(k)).map((k) => grow(k, new Set([...path, k])));
      kids.sort(byName);
      return { id, name: n.name, type: n.type, timer: n.timer || null, local: local.has(id), children: kids };
    };
    // Roots: products that use something, plus any user that nothing else uses and that isn't a local asset.
    const rootIds = [...children.keys()].filter((id) => PRODUCT.test((info.get(id) || {}).type || "") || (!hasUser.has(id) && !local.has(id)));
    const roots = rootIds.map((id) => ({ ...grow(id, new Set([id])), product: true })).sort(byName);
    const unused = data.assets.filter((a) => !hasUser.has(a.id) && !(children.get(a.id) || []).length).sort(byName);
    // A local asset used by nobody that has no root above it but uses others still needs a place.
    const orphans = data.assets.filter((a) => !hasUser.has(a.id) && (children.get(a.id) || []).length && !rootIds.includes(a.id)).sort(byName).map((a) => grow(a.id, new Set([a.id])));
    return { roots, orphans, unused };
  }

  const api = { SECTIONS, load, build, tree };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof global !== "undefined") global.AssetGroups = api;
})(typeof window !== "undefined" ? window : globalThis);
