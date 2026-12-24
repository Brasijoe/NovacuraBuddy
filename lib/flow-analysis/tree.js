/* Builds the analysis tree from the Hub (the in-browser version of download_tree): an application or component with the nested
 * assets from consists-of; components get their designer JSON, modules their FlowScript source. Each asset is fetched once. */
(function (global) {
  "use strict";
  const H = global.NovacuraHub;

  /* opts.versions: every module in the version its user is saved with (moduleVersions); without it (search) the current one. */
  function createLoader(orgId, onProgress = () => {}, { versions = false } = {}) {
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
      const node = { name: e.name || "(no name)", type: String(e.type || "unknown").toLowerCase(), def: null, source: null, children: [], id: e.id, version: e.headVersionId, ...(e.committedId ? { committedId: e.committedId } : {}), ...(e.location === undefined ? {} : { place: e.location ? e.location.packageName || "" : "library" }) };
      try {
        if (node.type === "component") { node.def = await definition(e.id); const u = await uncommitted(e.id, node.def); if (u) node.uncommitted = u; }
        else if (node.type === "module" && !versions) node.source = await moduleSource(e.id, e.headVersionId);
      } catch (err) {
        if (err.status === 401) throw err;
        node.error = err.message;
      }
      node.children = await Promise.all((e.consistsOf || []).map(nodeFromEntry));
      return node;
    }

    /* Modules a flow uses that are neither in the package nor in the organisation's library get missing: true. "The package" is the one of the
       application above the flow: a component of another package brings that package's modules, which are not in this one. Looked at: modules under the
       flow (consists-of also names ones that are gone or in another package), modules added to it (module-added) that consists-of leaves out, and names
       its steps use without the module being added: `open Name` in a script, except Flow's own modules, and IFS projection modules (…Handling).
       A list that cannot be read never makes a module missing: the flow then gets modulesUnchecked. */
    const packageList = (packageId) => once(`assets:${packageId}`, () => call(H.getPackageAssets, orgId, packageId));
    const libraryList = () => once("library", () => call(H.getLibraryAssets, orgId));
    const HANDLING = [/^\s*open\s+([A-Z]\w*Handling)\b/gim, /(?<![\w.\/"])([A-Z]\w*Handling)\s*\.\s*(?!svc\b)[A-Za-z_]/g];
    /* Modules that come with Flow (from the Hub's own script engine, HAR 2026-11-19), lower case. */
    const FLOW_MODULES = new Set(("seq math text date datetime time json xml csv crypto record queryable trace log logging http localstorage contextparams phrase phrasebook environment flow regex file convert " +
      "filesystem ftp sftp nicelabel opcua opc powershell m3 m3api signedvalue signing sessioninfo devicesessioninfo database email").split(" "));
    function modulesOf(def) { // added: id -> name; used: names in the steps
      const added = new Map(), used = new Set();
      (function walk(evs) {
        for (const e of evs || []) {
          if (!e) continue;
          if (e.type === "batch") walk(e.events);
          else if (e.type === "subworkflow-changed" && e.event) walk([e.event]);
          else if (e.type === "module-added" && e.moduleId) added.set(e.moduleId, e.name);
          else if (e.type === "module-removed" || e.type === "module-deleted") added.delete(e.moduleId);
          else if (e.type === "step-created" && e.configuration) {
            const text = global.NovacuraAnalysis.stepText(e.configuration);
            for (const rx of HANDLING) for (const m of text.matchAll(rx)) used.add(m[1]);
            const script = typeof e.configuration.script === "string" ? e.configuration.script.replace(/\/\/[^\n]*/g, "") : "";
            for (const m of script.matchAll(/^\s*open\s+([A-Za-z_]\w*)\s*;?\s*$/gim)) if (!FLOW_MODULES.has(m[1].toLowerCase())) used.add(m[1]);
          }
        }
      })(def.data);
      return { added, used };
    }
    async function findMissing(root, packageId) {
      const flows = [];
      (function walk(n, pkg) { if (n.type === "package") pkg = n.id; if (n.def) flows.push([n, pkg]); n.children.forEach((c) => walk(c, pkg)); })(root, packageId);
      const seen = new Map();
      await Promise.all(flows.map(async ([n, pkg]) => {
        if (!seen.has(n.def)) seen.set(n.def, modulesOf(n.def));
        const { added, used } = seen.get(n.def), mods = n.children.filter((c) => c.type === "module" && c.id);
        const known = new Set(mods.map((c) => c.id)), names = new Set([...mods.map((c) => c.name), ...added.values()]);
        const lost = [...added].filter(([id]) => !known.has(id)), loose = [...used].filter((name) => !names.has(name));
        if (!mods.length && !lost.length && !loose.length) return;
        let assets;
        try {
          const p = n.def.packageInfo, own = pkg || (p && (p.id || p.packageId)); // packageInfo null: a flow in the library
          if (!own && p !== null) throw new Error("the package of this flow is not known");
          assets = (await Promise.all([libraryList(), ...(own ? [packageList(own)] : [])])).flatMap((l, i) => (l || []).map((a) => ({ ...a, inLibrary: !i })));
          if (own) { const pack = ((await packages()).find((x) => x.id === own) || {}).name || ""; for (const a of assets) a.place = a.inLibrary ? "library" : pack; }
        } catch (err) { if (err.status === 401) throw err; n.modulesUnchecked = err.message; return; }
        const byId = new Map(assets.map((a) => [a.id, a])), byName = new Set(assets.filter((a) => a.type === "module").map((a) => a.name));
        for (const c of mods) if (!byId.has(c.id)) { // its source is still read when the Hub gives it
          c.missing = true;
          if (c.place && c.place !== "library") c.elsewhere = c.place; else delete c.place;
          if (byName.has(c.name)) c.sameName = true;
        }
        const node = (name, id) => ({ name: name || "(no name)", type: "module", def: null, source: null, children: [], ...(id ? { id } : {}) });
        for (const [id, name] of lost) {
          const a = byId.get(id), m = a && a.mainBranch; // it exists: only consists-of left it out
          n.children.push(a ? { ...node(a.name, id), version: m && m.headVersionId, place: a.place || "library", ...(m && m.latestCommitted ? { committedId: m.latestCommitted.id } : {}) }
            : { ...node(name, id), missing: true, ...(byName.has(name) ? { sameName: true } : {}) });
        }
        for (const name of loose) if (!byName.has(name)) n.children.push({ ...node(name), missing: true, notAdded: true });
      }));
    }

    /* The Hub links an application or component to a committed version of each module it uses (assets[].assetVersion in its definition), which can
       be older than the module's newest one; consists-of only names the newest. Gives every module node below root the version its user is linked
       to: version, number ("7") and that version's source. A version that cannot be read falls back to the current source (versionError). */
    async function moduleVersions(root, packageId) { // packageId: the package that is analysed; package nodes in the tree have their own
      await findMissing(root, packageId);
      const mods = [];
      (function walk(n) {
        const linked = new Map(((n.def && n.def.assets) || []).map((a) => [a.assetId, a.assetVersion]));
        for (const c of n.children) { const v = c.type === "module" && c.id && (linked.get(c.id) || c.committedId || c.version); if (v) mods.push([c, v]); walk(c); }
      })(root);
      const wanted = new Map(mods.filter(([, v]) => v).map(([c, v]) => [`${c.id}:${v}`, { itemId: c.id, versionId: v }])), list = [...wanted.values()], numbers = new Map();
      const batches = [];
      for (let i = 0; i < list.length; i += 100) batches.push(call(H.getVersionsBatch, orgId, list.slice(i, i + 100)).then((r) => { for (const v of r || []) if (v && v.number != null) numbers.set(`${v.itemId}:${v.versionId}`, String(v.number)); }, (err) => { if (err.status === 401) throw err; })); // no numbers: the modules are still told apart
      await Promise.all([...batches, ...mods.map(async ([c, v]) => {
        const current = c.version;
        if (c.source != null && v === current) return;
        try { c.source = await moduleSource(c.id, v); c.version = v; delete c.error; } catch (err) {
          if (err.status === 401) throw err;
          try { if (v === current || !current) throw err; c.source = await moduleSource(c.id, current); c.version = v; c.versionError = err.message; } catch (e) { if (e.status === 401) throw e; if (!c.missing) c.error = e.message; else { c.source = null; delete c.error; } }
        }
      })]);
      for (const [c, v] of mods) { const no = numbers.get(`${c.id}:${v}`); if (no) c.number = no; }
      return root;
    }

    /* The designer item behind a product: an application's product id is its item id, an automation's is not (the designer answers 422
       for it): its asset id is, as Event Triggers reads it. */
    const productItemId = (p) => {
      if (p.type === "application") return p.id; // as in the extension; its versionInfo.assets are the assets it uses, not itself
      const fromBranch = (((p.mainBranch || {}).versionInfo || {}).assets || []).find((u) => !u.usedIndirectly);
      return (p.assetDto && p.assetDto.assetId) || p.assetId || (fromBranch && fromBranch.assetId) || p.id;
    };
    const isProductOf = (itemId) => (p) => p.id === itemId || productItemId(p) === itemId;

    /* The package and the product of a designer item: the package named in its packageInfo (or the given one), else the first package whose products list it. */
    async function findProduct(itemId, packageInfo, packageId) {
      const all = await packages();
      const hints = new Set(packageId ? [packageId] : []);
      if (!packageId) (function collect(v) { if (typeof v === "string") hints.add(v); else if (v && typeof v === "object") Object.values(v).forEach(collect); })(packageInfo);
      const ordered = [...all.filter((p) => hints.has(p.id)), ...(packageId ? [] : all.filter((p) => !hints.has(p.id)))];
      for (const p of ordered) {
        const prod = (await products(p.id)).find(isProductOf(itemId));
        if (prod) return { packageId: p.id, productId: prod.id };
      }
      if (packageId) return { packageId, productId: itemId };
      throw new Error("Could not find the package of this application.");
    }

    /* Tree node for one application, automation or component (its designer JSON plus nested assets). */
    async function itemNode(itemId, packageId) {
      const def = await definition(itemId);
      const type = String(def.itemType || "unknown").toLowerCase();
      let productId = itemId, deps;
      if (type === "component") deps = await call(H.getAssetConsistsOf, orgId, itemId);
      else {
        const f = await findProduct(itemId, def.packageInfo, packageId);
        productId = f.productId;
        deps = await call(H.getProductConsistsOf, orgId, f.packageId, productId);
      }
      const u = await uncommitted(itemId, def);
      return { name: def.name || itemId, type, def, source: null, id: itemId, ...(u ? { uncommitted: u } : {}), children: await Promise.all(entries(deps, productId).map(nodeFromEntry)) };
    }

    /* A portal page or automation has no flow of its own, so it is not read from the designer: a page shows the components of its portlets,
       an automation the component it runs (with everything that uses). */
    const WRAPPERS = new Set(["page", "automation"]);
    async function wrapperNode(p, packageId, opts) {
      const [deps, opened] = await Promise.all([call(H.getProductConsistsOf, orgId, packageId, p.id), opts.opens && p.type === "page" ? openedApps(p.id, packageId) : {}]);
      return { name: p.name, type: p.type, def: null, source: null, id: p.id, ...(opened.failed ? { warning: opened.failed } : {}),
        children: [...await Promise.all(entries(deps, p.id).map(nodeFromEntry)), ...(opened.refs || [])] };
    }
    /* The applications a portal page opens (buttons in its portlets), as names under the page (ref: the application itself is analysed where it
       stands on its own). They are only in the page's content on the board service, not in consists-of. Pages are edited in the Development
       environment. {refs}, or {failed: text}: a page that cannot be read never stops the analysis. */
    const developmentEnv = () => once("dev", async () => {
      const env = ((await call(H.getEnvironments, orgId)) || []).find((e) => e.type === 0);
      if (!env) throw new Error("no Development environment");
      return env.id;
    });
    async function openedApps(pageId, packageId) {
      try {
        const opens = new Set();
        (function walk(v) {
          if (typeof v === "string") { if (/^\s*[[{]/.test(v)) { try { v = JSON.parse(v); } catch (e) { return; } walk(v); } }
          else if (v && typeof v === "object") {
            if (v.buttonId != null && v.type === 0 && typeof v.id === "string") opens.add(v.id.toLowerCase());
            Object.values(v).forEach(walk);
          }
        })(await call(H.getPortalPageContent, orgId, await developmentEnv(), pageId));
        const find = async (id, pid) => (await products(pid)).find((x) => x.id.toLowerCase() === id);
        const refs = [];
        for (const id of opens) {
          let app = await find(id, packageId);
          if (!app) for (const p of await packages()) if ((app = await find(id, p.id))) break;
          refs.push({ name: app ? app.name : "(unknown application)", type: "application", def: null, source: null, id: app ? app.id : id, ref: true, children: [], ...(app ? {} : { error: "A button opens an application that is not in Flow (or that you have no access to)." }) });
        }
        return { refs: refs.sort((a, b) => a.name.localeCompare(b.name)) };
      } catch (err) { if (err.status === 401) throw err; return { failed: err.message }; }
    }
    /* Marks the assets that a portal page or automation of the package uses itself, from the product list (no extra call): one that an
       application lists but does not use is then "not used here", not "not used". */
    async function markOtherUses(packageId, nodes) {
      const used = new Set((await products(packageId)).filter((p) => WRAPPERS.has(p.type)).flatMap((p) => (((p.mainBranch || {}).versionInfo || {}).assets || []).filter((u) => !u.usedIndirectly).map((u) => u.assetId)));
      (function walk(list) { for (const n of list) { if (used.has(n.id)) n.usedElsewhere = true; walk(n.children); } })(nodes);
    }

    /* opts.opens: also read which applications the portal pages open; the search does not need that. */
    async function itemTree(itemId, packageId, opts = {}) {
      const wrapper = packageId && (await products(packageId)).find((p) => p.id === itemId && WRAPPERS.has(p.type));
      const node = wrapper ? await wrapperNode(wrapper, packageId, opts) : await itemNode(itemId, packageId);
      const owner = wrapper || node.type === "component" ? packageId : (await findProduct(itemId, node.def.packageInfo, packageId)).packageId;
      if (!wrapper && node.type !== "component") await markOtherUses(owner, [node]);
      const root = { name: node.name, type: "root", def: null, source: null, children: [node] };
      return versions ? moduleVersions(root, owner) : root;
    }

    /* Applications (and workflows), automations and portal pages with their assets, and the package's own assets (components,
       modules) that none of those use. */
    const ITEM_PRODUCTS = new Set(["application", "workflow"]);
    async function packageChildren(packageId, opts) {
      const list = (await products(packageId)).filter((p) => ITEM_PRODUCTS.has(p.type) || WRAPPERS.has(p.type));
      const children = await Promise.all(list.map(async (p) => {
        try {
          return WRAPPERS.has(p.type) ? await wrapperNode(p, packageId, opts) : await itemNode(productItemId(p), packageId);
        } catch (err) {
          if (err.status === 401) throw err;
          return { name: p.name, type: p.type, def: null, source: null, id: p.id, children: [], error: err.message };
        }
      }));
      // Assets of the package that no application, automation or page above uses.
      const seen = new Set();
      (function collect(n) { if (n.id) seen.add(n.id); n.children.forEach(collect); })({ children });
      // What a product lists (also what it uses through a component) is used, even when the nested answer above leaves it out.
      const listed = new Set(list.flatMap((p) => (((p.mainBranch || {}).versionInfo || {}).assets || []).map((u) => u.assetId)));
      let own = [];
      try { own = (await packageList(packageId)) || []; } catch (err) { if (err.status === 401) throw err; }
      const packageName = ((await packages()).find((p) => p.id === packageId) || {}).name || "";
      const loose = await Promise.all(own.filter((a) => a && a.id && !seen.has(a.id) && (a.type === "component" || a.type === "module")).map(async (a) => {
        let kids = [];
        if (a.type === "component") { try { kids = entries(await call(H.getAssetConsistsOf, orgId, a.id), a.id); } catch (err) { if (err.status === 401) throw err; } }
        const node = await nodeFromEntry({ id: a.id, name: a.name, type: a.type, headVersionId: a.mainBranch && a.mainBranch.headVersionId, committedId: ((a.mainBranch || {}).latestCommitted || {}).id, location: { packageName }, consistsOf: kids });
        node.unused = !listed.has(a.id);
        return node;
      }));
      return [...children.sort((a, b) => a.name.localeCompare(b.name)), ...loose.sort((a, b) => a.name.localeCompare(b.name))]; // assets nothing uses come last
    }

    /* Everything in a package. opts: as in itemTree. */
    async function packageTree(packageId, packageName, opts = {}) {
      const name = packageName || ((await packages()).find((p) => p.id === packageId) || {}).name || "Package";
      const children = await packageChildren(packageId, opts);
      await markOtherUses(packageId, children);
      const root = { name, type: "root", def: null, source: null, children };
      return versions ? moduleVersions(root, packageId) : root;
    }

    /* Packages of the organisation with their applications, automations and portal pages (names only, nothing analysed): [{id, name, apps: [{id, name}]}]. */
    async function orgOverview() {
      const all = [...(await packages())].sort((a, b) => String(a.name).localeCompare(String(b.name)));
      return Promise.all(all.map(async (p) => ({ id: p.id, name: p.name,
        apps: (await products(p.id)).filter((x) => ITEM_PRODUCTS.has(x.type) || WRAPPERS.has(x.type)).map((x) => ({ id: WRAPPERS.has(x.type) ? x.id : productItemId(x), name: x.name, type: x.type })).sort((a, b) => a.name.localeCompare(b.name)) })));
    }

    const packageAssets = (packageId) => call(H.getPackageAssets, orgId, packageId);
    const libraryAssets = () => call(H.getLibraryAssets, orgId);

    return { itemTree, packageTree, moduleVersions, orgOverview, packages, products, packageAssets, libraryAssets, definition, moduleSource, productItemId, stats };
  }

  global.NovacuraTree = { createLoader };
})(typeof globalThis !== "undefined" ? globalThis : this);
