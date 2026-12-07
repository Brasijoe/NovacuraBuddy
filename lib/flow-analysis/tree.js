/* Builds the analysis tree from the Hub (the in-browser version of download_tree): an application or component with the nested
 * assets from consists-of; components get their designer JSON, modules their FlowScript source. Each asset is fetched once. */
(function (global) {
  "use strict";
  const H = global.NovacuraHub;

  function createLoader(orgId, onProgress = () => {}) {
    const stats = { started: 0, done: 0 };
    let active = 0;
    const queue = [];
    const MAX = 6; // parallel Hub calls
    function pump() {
      while (active < MAX && queue.length) {
        const [fn, args, resolve, reject] = queue.shift();
        active++;
        fn(...args).then(resolve, reject).finally(() => { active--; stats.done++; onProgress(stats); pump(); });
      }
    }
    const call = (fn, ...args) => new Promise((resolve, reject) => { stats.started++; onProgress(stats); queue.push([fn, args, resolve, reject]); pump(); });
    const memo = new Map();
    const once = (key, make) => { if (!memo.has(key)) memo.set(key, make()); return memo.get(key); };

    const definition = (id) => once(`def:${id}`, () => call(H.getItemDefinition, orgId, id));
    const moduleSource = (id, versionId) => once(`mod:${id}:${versionId}`, () => call(H.getModuleXml, orgId, id, versionId).then(H.moduleSourceFromXml));
    /* Steps added since the last commit (the flow has unsaved changes): ids of steps in the designer definition that the last committed
       version does not have. The analysis does not report them as not connected (work in progress). */
    const stepIds = (def) => {
      const ids = new Set();
      (function walk(evs) { for (const e of evs || []) { if (!e) continue; if (e.type === "batch") walk(e.events); else if (e.type === "subworkflow-changed" && e.event) walk(e.event.type === "batch" ? e.event.events : [e.event]); else if (e.type === "step-created") ids.add(e.id); } })(def && def.data);
      return ids;
    };
    const unwrap = (resp) => { const seen = [resp]; while (seen.length) { const v = seen.shift(); if (Array.isArray(v)) return { data: v }; if (v && typeof v === "object") { if (Array.isArray(v.data)) return v; seen.push(...Object.values(v).filter((x) => x && typeof x === "object")); } } return null; };
    const uncommitted = (id, def) => once(`unc:${id}`, async () => {
      if (!def || !def.hasChanges || !def.lastCommittedVersionId || def.lastCommittedVersionId === def.headVersionId) return null;
      try {
        const committed = stepIds(unwrap(await call(H.getCommittedVersion, orgId, id, def.lastCommittedVersionId)));
        const added = [...stepIds(def)].filter((s) => !committed.has(s));
        return added.length ? added : null;
      } catch (err) { if (err.status === 401) throw err; return null; }
    });
    const packages = () => once("packages", () => call(H.getPackages, orgId));
    const products = (packageId) => once(`products:${packageId}`, () => call(H.getProducts, orgId, packageId));

    function entries(resp, rootId) { // consists-of answers with a list of entries; accept a single root entry too
      const list = Array.isArray(resp) ? resp : resp && Array.isArray(resp.consistsOf) ? resp.consistsOf : [];
      return list.length === 1 && list[0].id === rootId ? list[0].consistsOf || [] : list;
    }

    async function nodeFromEntry(e) {
      const node = { name: e.name || "(no name)", type: String(e.type || "unknown").toLowerCase(), def: null, source: null, children: [], id: e.id, version: e.headVersionId };
      try {
        if (node.type === "component") { node.def = await definition(e.id); const u = await uncommitted(e.id, node.def); if (u) node.uncommitted = u; }
        else if (node.type === "module") node.source = await moduleSource(e.id, e.headVersionId);
      } catch (err) {
        if (err.status === 401) throw err;
        node.error = err.message;
      }
      node.children = await Promise.all((e.consistsOf || []).map(nodeFromEntry));
      return node;
    }

    async function findPackage(productId, packageInfo) {
      const all = await packages();
      const hints = new Set();
      (function collect(v) { if (typeof v === "string") hints.add(v); else if (v && typeof v === "object") Object.values(v).forEach(collect); })(packageInfo);
      const hit = all.find((p) => hints.has(p.id));
      if (hit) return hit.id;
      const found = await Promise.all(all.map(async (p) => ((await products(p.id)).some((x) => x.id === productId) ? p.id : null)));
      const id = found.find(Boolean);
      if (!id) throw new Error("Could not find the package of this application.");
      return id;
    }

    /* Tree node for one application or component (its designer JSON plus nested assets). */
    async function itemNode(itemId, packageId) {
      const def = await definition(itemId);
      const type = String(def.itemType || "unknown").toLowerCase();
      const deps = type === "component" ? await call(H.getAssetConsistsOf, orgId, itemId)
        : await call(H.getProductConsistsOf, orgId, packageId || (await findPackage(itemId, def.packageInfo)), itemId);
      const u = await uncommitted(itemId, def);
      return { name: def.name || itemId, type, def, source: null, id: itemId, ...(u ? { uncommitted: u } : {}), children: await Promise.all(entries(deps, itemId).map(nodeFromEntry)) };
    }

    async function itemTree(itemId, packageId) {
      const node = await itemNode(itemId, packageId);
      return { name: node.name, type: "root", def: null, source: null, children: [node] };
    }

    /* Applications (with their assets) and portal pages of a package. */
    async function packageChildren(packageId) {
      const list = (await products(packageId)).filter((p) => p.type === "application" || p.type === "page");
      const children = await Promise.all(list.map(async (p) => {
        try {
          if (p.type === "application") return await itemNode(p.id, packageId);
          const deps = await call(H.getProductConsistsOf, orgId, packageId, p.id);
          return { name: p.name, type: "page", def: null, source: null, id: p.id, children: await Promise.all(entries(deps, p.id).map(nodeFromEntry)) };
        } catch (err) {
          if (err.status === 401) throw err;
          return { name: p.name, type: p.type, def: null, source: null, id: p.id, children: [], error: err.message };
        }
      }));
      return children.sort((a, b) => a.name.localeCompare(b.name));
    }

    /* Every application and portal page of a package. */
    async function packageTree(packageId, packageName) {
      const name = packageName || ((await packages()).find((p) => p.id === packageId) || {}).name || "Package";
      return { name, type: "root", def: null, source: null, children: await packageChildren(packageId) };
    }

    /* Packages of the organisation with their applications (names only, nothing analysed): [{id, name, apps: [{id, name}]}]. */
    async function orgOverview() {
      const all = [...(await packages())].sort((a, b) => String(a.name).localeCompare(String(b.name)));
      return Promise.all(all.map(async (p) => ({ id: p.id, name: p.name,
        apps: (await products(p.id)).filter((x) => x.type === "application").map((x) => ({ id: x.id, name: x.name })).sort((a, b) => a.name.localeCompare(b.name)) })));
    }

    return { itemTree, packageTree, orgOverview, packages, products, stats };
  }

  global.NovacuraTree = { createLoader };
})(typeof globalThis !== "undefined" ? globalThis : this);
