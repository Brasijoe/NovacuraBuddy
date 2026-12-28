/* ============================================================
   Flow Transfer — export a flow with everything it references
   (modules, sub-flows, other assets) into one JSON package, and
   import such a package into any organisation/package the Flow
   session can reach ("copy" is export + import without a file).
   The background worker calls these with its bound flowFetch.
   ============================================================ */
(function (global) {
  const FlowConnectRest = typeof require === "function" ? require("./flow-connect-rest.js") : global.FlowConnectRest;
  const FlowModules = typeof require === "function" ? require("./flow-modules.js") : global.FlowModules;
  const FlowDesignerTab = typeof require === "function" ? require("./flow-designer-tab.js") : global.FlowDesignerTab;
  const { throwWithResponseBody } = FlowConnectRest;

  const FORMAT = "novacura-buddy-flow";
  const FORMAT_VERSION = 1;
  const API = "/admin/application/api/v2/organisations";

  const isModule = (asset) => asset.type === "module";
  const isProduct = (asset) => /^(application|page|automation)$/.test(asset.type);
  /** The assets the user picked for export: `rootIds` (several flows, a whole package) or the
   *  single `rootId` of a one-flow export. */
  const rootIdsOf = (pkg) => (Array.isArray(pkg.rootIds) && pkg.rootIds.length ? pkg.rootIds : [pkg.rootId]);

  /* --- pure helpers --- */

  /** Throws unless `pkg` is a flow package this version can import. */
  function validatePackage(pkg) {
    if (!pkg || typeof pkg !== "object" || pkg.format !== FORMAT) throw new Error("This is not a NovacuraBuddy flow export (format field missing).");
    if (pkg.formatVersion > FORMAT_VERSION) throw new Error(`This flow export needs a newer NovacuraBuddy (format ${pkg.formatVersion}).`);
    if (!pkg.assets || !rootIdsOf(pkg).every((id) => pkg.assets[id])) throw new Error("The flow export is missing one of its exported flows.");
    for (const asset of Object.values(pkg.assets)) {
      if (isModule(asset) && typeof asset.source !== "string") throw new Error(`Module ${asset.name} has no source in the export.`);
      if (!isModule(asset) && !asset.designer) throw new Error(`${asset.name} has no flow data in the export.`);
    }
    return pkg;
  }

  /** Every distinct connector a flow's steps use ({ id, name, type } on `connector` keys). */
  function collectConnectors(value, out) {
    const found = out || new Map();
    if (Array.isArray(value)) {
      for (const v of value) collectConnectors(v, found);
    } else if (value && typeof value === "object") {
      for (const [key, v] of Object.entries(value)) {
        if (key === "connector" && v && typeof v === "object" && v.id) {
          if (!found.has(v.id)) found.set(v.id, { id: v.id, name: v.name || "", type: v.type || "" });
        } else {
          collectConnectors(v, found);
        }
      }
    }
    return found;
  }

  /** Deep copy of `value` with every string equal to a key of `idMap` replaced by its value, and
   *  every `connector` object whose id is in `connectorMap` replaced by the mapped connector (or
   *  null). Ids are GUIDs, so an exact-value match never hits unrelated text. */
  function remap(value, idMap, connectorMap) {
    if (typeof value === "string") return Object.prototype.hasOwnProperty.call(idMap, value) ? idMap[value] : value;
    if (Array.isArray(value)) return value.map((v) => remap(v, idMap, connectorMap));
    if (!value || typeof value !== "object") return value;
    const out = {};
    for (const [key, v] of Object.entries(value)) {
      if (key === "connector" && v && typeof v === "object" && v.id && connectorMap && Object.prototype.hasOwnProperty.call(connectorMap, v.id)) {
        const target = connectorMap[v.id];
        out[key] = target ? { ...v, id: target.id, name: target.name, type: target.type || v.type } : null;
      } else {
        out[key] = remap(v, idMap, connectorMap);
      }
    }
    return out;
  }

  /** Asset ids in the order they must be created: every asset after the assets it references,
   *  the root flow last. A reference cycle is broken at the asset first reached twice. */
  function dependencyOrder(pkg) {
    const order = [];
    const state = new Map(); // id -> "visiting" | "done"
    function visit(id) {
      if (state.has(id) || !pkg.assets[id]) return;
      state.set(id, "visiting");
      const asset = pkg.assets[id];
      for (const ref of (asset.designer && asset.designer.assets) || []) visit(ref.assetId);
      state.set(id, "done");
      order.push(id);
    }
    for (const id of rootIdsOf(pkg)) visit(id);
    for (const id of Object.keys(pkg.assets)) if (!state.has(id)) order.push(id); // unreachable leftovers
    return order;
  }

  /** The IFS projection a module was generated from (its `#importSource("…/Name.svc")` header,
   *  written by FlowModules.generateModuleCode), or null for any other module. */
  function ifsProjectionOf(source) {
    const header = /^\s*\/\*[\s\S]*?\*\//.exec(String(source || ""));
    const m = header && /#importSource\("[^"]*?\/([A-Za-z0-9_]+)\.svc[^"]*"\)/.exec(header[0]);
    return m ? m[1] : null;
  }

  /** The choices one package asset offers against `existing` (its same-name, same-type match in
   *  the target, or null) and the default. "create" next to an existing asset in the target
   *  location would make a second asset of the same name there, so it is only offered when the
   *  match lives elsewhere (App Library vs. package). An IFS module can also be "regenerate"d:
   *  generated fresh from the target's IFS instance (into the existing module when there is
   *  one) — the default for an IFS module the target doesn't have yet. */
  function choicesFor({ isRoot, existing, targetLocation, ifs }) {
    const regenerate = ifs ? ["regenerate"] : [];
    if (!existing) return { options: [...regenerate, "create"], choice: ifs ? "regenerate" : "create" };
    if (isRoot) return { options: ["create", "update"], choice: "create" };
    const options = ["use", "update", ...regenerate];
    if (existing.location !== targetLocation) options.push("create");
    return { options, choice: "use" };
  }

  /** Same name and type, the target package's asset first, then the App Library's. */
  function findMatch(asset, packageAssets, libraryAssets) {
    const name = String(asset.name).toUpperCase();
    const hit = (list) => (list || []).find((a) => a.type === asset.type && String(a.name).toUpperCase() === name);
    const inPackage = hit(packageAssets);
    if (inPackage) return { ...inPackage, location: "package" };
    const inLibrary = hit(libraryAssets);
    return inLibrary ? { ...inLibrary, location: "library" } : null;
  }

  /** A free name for a copy of a flow in `assets` ("X (copy)", "X (copy 2)", ...); `taken` may be
   *  a Set of upper-cased names to also avoid (and is extended with the result). */
  function copyName(name, assets, takenNames) {
    const taken = takenNames || new Set();
    for (const a of assets || []) taken.add(String(a.name).toUpperCase());
    let candidate = name;
    for (let i = 1; taken.has(String(candidate).toUpperCase()); i++) candidate = i === 1 ? `${name} (copy)` : `${name} (copy ${i})`;
    taken.add(String(candidate).toUpperCase());
    return candidate;
  }

  /* --- updating a flow in place --- */

  /** What a flow's event list adds up to: entity id -> its latest created event ("x-created" adds,
   *  "x-deleted" / "x-removed" drops), the modules still added, and the phrase keys present. */
  function aliveEntries(data) {
    const entities = new Map(), modules = new Set(), phrases = new Set();
    for (const e of Array.isArray(data) ? data : []) {
      if (!e || typeof e !== "object") continue;
      const type = String(e.type || "");
      if (type === "module-added" && e.moduleId) modules.add(e.moduleId);
      else if (type === "module-removed" && e.moduleId) modules.delete(e.moduleId);
      else if (type === "phrase-added" && e.key) phrases.add(e.key);
      else if (/-created$/.test(type) && e.id) entities.set(e.id, e);
      else if (/-(deleted|removed)$/.test(type) && e.id) entities.delete(e.id);
      else if (type === "item-moved" && entities.has(e.id) && e.newLocation) entities.set(e.id, { ...entities.get(e.id), location: e.newLocation });
      else if (type === "configuration-changed" && entities.has(e.stepId)) entities.set(e.stepId, { ...entities.get(e.stepId), configuration: e.configuration });
    }
    return { entities, modules, phrases };
  }

  /** The events that turn a flow holding `existingData` into the one described by `newData`. The
   *  Designer save APPENDS events to the head version (it never replaces), so an update has to say
   *  what disappears too: arrows and steps (and modules) that are in the target but not in the
   *  file get a deleted event (arrows first), steps both have get a configuration-changed event
   *  when their configuration differs, everything new is created as in the file. Anything the file
   *  and the target already agree on is not sent again (re-sending duplicated steps and arrows). */
  function updateEvents(existingData, newData) {
    const cur = aliveEntries(existingData), want = aliveEntries(newData);
    const out = [];
    const gone = [...cur.entities.entries()].filter(([id]) => !want.entities.has(id));
    const kindOf = (e) => String(e.type).replace(/-created$/, "");
    for (const [id, e] of gone.filter(([, e]) => kindOf(e) === "arrow")) out.push({ type: "arrow-deleted", id });
    for (const [id, e] of gone.filter(([, e]) => kindOf(e) !== "arrow")) out.push(kindOf(e) === "step" ? { type: "step-deleted", id, stepId: id } : { type: `${kindOf(e)}-deleted`, id }); // the Connect API requires stepId on step-deleted
    for (const moduleId of cur.modules) if (!want.modules.has(moduleId)) out.push({ type: "module-removed", moduleId });
    for (const e of newData) {
      if (!e || typeof e !== "object") continue;
      if (/-created$/.test(String(e.type)) && e.id) {
        if (!want.entities.has(e.id)) continue; // created and deleted again inside the file
        const have = cur.entities.get(e.id);
        if (!have) out.push(e);
        else if (e.type === "step-created") {
          if (JSON.stringify(have.configuration) !== JSON.stringify(e.configuration)) out.push({ type: "configuration-changed", stepId: e.id, configuration: e.configuration });
          const a = have.location, b = e.location;
          if (b && (!a || a.x !== b.x || a.y !== b.y)) out.push({ type: "item-moved", id: e.id, newLocation: { x: b.x, y: b.y } });
        }
        continue;
      }
      if (/-(deleted|removed)$/.test(String(e.type)) && e.id) continue; // already folded into what is alive
      if (e.type === "module-added" && cur.modules.has(e.moduleId)) continue;
      if (e.type === "phrase-added" && cur.phrases.has(e.key)) continue;
      out.push(e);
    }
    return out;
  }

  /** Throws unless the flow's data, read back, holds exactly the entities `newData` describes. */
  function checkReplaced(readBackData, newData) {
    const got = aliveEntries(readBackData).entities, want = aliveEntries(newData).entities;
    const missing = [...want.keys()].filter((id) => !got.has(id)).length;
    const extra = [...got.keys()].filter((id) => !want.has(id)).length;
    if (missing || extra) return { ok: false, missing, extra };
    return { ok: true, missing: 0, extra: 0 };
  }

  /* --- Flow Connect reads --- */

  async function getJson(flowFetch, path, what) {
    const res = await flowFetch(path);
    if (!res.ok) await throwWithResponseBody(res, `Could not load ${what}`);
    return res.json();
  }

  async function listOrganisations({ flowFetch }) {
    const me = await getJson(flowFetch, "/admin/security/api/v3/user/whoAmI", "your Flow organisations");
    return (me.organizations || []).map((o) => ({ id: o.id, name: o.name })).sort((a, b) => a.name.localeCompare(b.name));
  }

  async function listPackages({ flowFetch, orgId }) {
    const packages = await getJson(flowFetch, `${API}/${orgId}/packages`, "packages");
    return (packages || []).map((p) => ({ id: p.id, name: p.name })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** A package's assets (or the App Library's, packageId null) for the export picker. */
  async function listPackageAssets({ flowFetch, orgId, packageId }) {
    const assets = await FlowModules.listAssets({ flowFetch, orgId, packageId: packageId || null });
    return assets.map((a) => ({ id: a.id, name: a.name, type: a.type })).sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
  }

  async function listConnectors({ flowFetch, orgId }) {
    const connectors = await getJson(flowFetch, `/admin/admin-connector/api/organisation/${orgId}/connectors`, "connectors");
    return (connectors || []).map((c) => ({ id: c.id, name: c.name, type: c.type }));
  }

  /** A module's FlowScript at a given version: the designer XML commitModuleCode writes, else the
   *  { name, source } data document. Both GETs are UNVERIFIED (only their POSTs were captured). */
  async function readModuleSource({ flowFetch, orgId, assetId, versionId }) {
    const xmlRes = await flowFetch(`${API}/${orgId}/items/${assetId}/designerXml/${versionId}`);
    if (xmlRes.ok) {
      const xml = await xmlRes.text();
      const match = xml.match(/<Source>([\s\S]*)<\/Source>/);
      if (match) return match[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
    }
    const dataRes = await flowFetch(`${API}/${orgId}/items/${assetId}/data/${versionId}`);
    if (!dataRes.ok) await throwWithResponseBody(dataRes, "Could not read module source");
    const text = await dataRes.text();
    try {
      const body = JSON.parse(text);
      if (body && typeof body.source === "string") return body.source;
    } catch (e) { /* not JSON */ }
    throw new Error("Module source not found in its designer XML or data document.");
  }

  /** Apps, pages and automations ("products") of a package. The asset listing leaves them out, so
   *  an app's main flow is found only here; its id is the id of its designer item. */
  async function listProducts({ flowFetch, orgId, packageId }) {
    if (!packageId) return [];
    const res = await flowFetch(`${API}/${orgId}/packages/${packageId}/products`);
    if (!res.ok) return [];
    const body = await res.json().catch(() => []);
    return (Array.isArray(body) ? body : []).filter((p) => p && p.id);
  }

  /** A package's assets plus its products (the target of an import: a flow of the same name and
   *  type is a match whether it is a component or an app). */
  async function listAssetsAndProducts({ flowFetch, orgId, packageId }) {
    const [assets, products] = await Promise.all([
      FlowModules.listAssets({ flowFetch, orgId, packageId }),
      listProducts({ flowFetch, orgId, packageId }).catch(() => [])
    ]);
    const ids = new Set(assets.map((a) => a.id));
    return [...assets, ...products.filter((p) => !ids.has(p.id))];
  }

  /** Finds asset metadata by id: the flow's package (assets and products), the App Library, then
   *  every other package. */
  function createAssetLocator({ flowFetch, orgId, packageId }) {
    const byId = new Map();
    let searchedAll = false;
    const add = (assets, location, pkgId) => { for (const a of assets || []) if (!byId.has(a.id)) byId.set(a.id, { ...a, location, packageId: pkgId }); };
    let first = null;
    return async function locate(id) {
      if (!first) {
        first = Promise.all([
          packageId ? listAssetsAndProducts({ flowFetch, orgId, packageId }) : Promise.resolve([]),
          FlowModules.listAssets({ flowFetch, orgId, packageId: null }).catch(() => [])
        ]).then(([pkgAssets, libAssets]) => { add(pkgAssets, "package", packageId); add(libAssets, "library", null); });
      }
      await first;
      if (!byId.has(id) && !searchedAll) {
        searchedAll = true;
        for (const p of await listPackages({ flowFetch, orgId }).catch(() => [])) {
          if (p.id === packageId) continue;
          add(await listAssetsAndProducts({ flowFetch, orgId, packageId: p.id }).catch(() => []), "other-package", p.id);
          if (byId.has(id)) break;
        }
      }
      return byId.get(id) || null;
    };
  }

  function designerSnapshot(designerData) {
    return {
      assets: designerData.assets || [],
      data: Array.isArray(designerData.data) ? designerData.data : [],
      parameterTypeExpression: designerData.parameterTypeExpression || "{}",
      resultTypeExpression: designerData.resultTypeExpression || "{}",
      isInbox: !!designerData.isInbox,
      hasSuitcase: !!designerData.hasSuitcase,
      architecture: designerData.architecture || "sequential"
    };
  }

  /** Reads the flow `itemId` and, recursively, every asset it references into one package. */
  function exportFlow({ flowFetch, orgId, packageId, itemId, generator, log }) {
    return exportAssets({ flowFetch, orgId, packageId, rootIds: [itemId], generator, log });
  }

  /** Reads the picked assets (flows, modules, a whole package) and, recursively, every asset they
   *  reference into one package. */
  async function exportAssets({ flowFetch, orgId, packageId, rootIds, generator, log }) {
    if (!rootIds || !rootIds.length) throw new Error("Nothing selected to export.");
    const locate = createAssetLocator({ flowFetch, orgId, packageId });
    const assets = {};
    const warnings = [];
    const pending = rootIds.map((id) => ({ id, versionId: null }));
    while (pending.length) {
      const { id, versionId } = pending.shift();
      if (assets[id]) continue;
      const meta = await locate(id);
      if (!meta && !rootIds.includes(id)) {
        warnings.push(`Referenced asset ${id} was not found in this organisation and is left out.`);
        continue;
      }
      const base = {
        id,
        name: meta ? meta.name : "Flow",
        type: meta ? meta.type : "component",
        description: (meta && meta.description) || "",
        color: (meta && meta.color) || null,
        packageId: meta ? meta.packageId || null : packageId || null, // where it lives: lets an import recreate the packages
        versionId: versionId || (meta && meta.mainBranch ? meta.mainBranch.headVersionId : null)
      };
      if (log) log("Flow export: reading", base.type, base.name);
      if (isModule(base)) {
        assets[id] = { ...base, source: await readModuleSource({ flowFetch, orgId, assetId: id, versionId: base.versionId }) };
        continue;
      }
      const designer = designerSnapshot(await FlowDesignerTab.getDesignerData({ flowFetch, orgId, itemId: id }));
      assets[id] = { ...base, designer };
      for (const ref of designer.assets) pending.push({ id: ref.assetId, versionId: ref.assetVersion });
    }
    const connectors = [...collectConnectors(Object.values(assets).map((a) => a.designer || null)).values()];
    return {
      format: FORMAT,
      formatVersion: FORMAT_VERSION,
      exportedAt: new Date().toISOString(),
      generator: generator || "NovacuraBuddy",
      source: { orgId, packageId: packageId || null },
      rootId: rootIds[0],
      rootIds: rootIds.slice(),
      assets,
      connectors,
      warnings
    };
  }

  /** The assets a flow references directly ({ id, name, type }), for the environment tree's
   *  lazy expansion of a flow. */
  async function listAssetRefs({ flowFetch, orgId, itemId }) {
    const designer = await FlowDesignerTab.getDesignerData({ flowFetch, orgId, itemId });
    const info = designer.packageInfo;
    const locate = createAssetLocator({ flowFetch, orgId, packageId: info ? info.id || info.packageId || null : null });
    const out = [];
    for (const ref of designer.assets || []) {
      const meta = await locate(ref.assetId);
      out.push(meta ? { id: meta.id, name: meta.name, type: meta.type } : { id: ref.assetId, name: "(not found)", type: "unknown" });
    }
    return out.sort((a, b) => (a.type === "module") - (b.type === "module") || String(a.name).localeCompare(String(b.name)));
  }

  /** How many assets each flow references ({ [id]: n }, null when unreadable), a few reads at a
   *  time: the environment tree hides the expand arrow of a flow that references nothing. */
  async function countAssetRefs({ flowFetch, orgId, itemIds, concurrency }) {
    const out = {};
    const queue = (itemIds || []).slice();
    const worker = async () => {
      while (queue.length) {
        const id = queue.shift();
        out[id] = await FlowDesignerTab.getDesignerData({ flowFetch, orgId, itemId: id })
          .then((d) => (d.assets || []).length)
          .catch(() => null);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, concurrency || 3) }, worker));
    return out;
  }

  /** Exports what was ticked in the environment tree: whole packages (null = the App Library)
   *  and single assets, all from one organisation. */
  async function exportSelection({ flowFetch, orgId, packageIds, assetIds, generator, log }) {
    const rootIds = [];
    const add = (id) => { if (!rootIds.includes(id)) rootIds.push(id); };
    for (const packageId of packageIds || []) {
      const assets = await FlowModules.listAssets({ flowFetch, orgId, packageId });
      // Flows first, so a one-flow export is named after its flow.
      assets.sort((a, b) => (a.type === "module") - (b.type === "module")).forEach((a) => add(a.id));
    }
    for (const id of assetIds || []) add(id);
    const onlyPackage = (packageIds || []).length === 1 && !(assetIds || []).length ? packageIds[0] : null;
    const pkg = await exportAssets({ flowFetch, orgId, packageId: onlyPackage, rootIds, generator, log });
    // The ticked packages themselves, so an import can recreate them around their content.
    const real = (packageIds || []).filter(Boolean);
    if (real.length) {
      const all = await getJson(flowFetch, `${API}/${orgId}/packages`, "packages");
      pkg.packages = real.map((id) => {
        const p = (all || []).find((x) => x.id === id) || { id, name: id };
        return { id, name: p.name, description: p.description || "" };
      });
    }
    return pkg;
  }

  /** What importing `pkg` would do: per asset its match in the target and the allowed choices,
   *  per connector its same-name target connector. A flow can only use assets of its own package
   *  and of the global App Library, so App Library assets always go back to the App Library.
   *  `layout` decides where everything else goes:
   *  - { mode: "single" } (default): into `packageId` (null = the App Library);
   *  - { mode: "packages", packageChoices }: the exported packages are recreated ("create") or
   *    matched by name ("use") and get their content back.
   *  A row's `targetPackage` is a package id, null (App Library) or "new:<exported package id>". */
  async function planImport({ flowFetch, pkg, orgId, packageId, layout }) {
    validatePackage(pkg);
    const byPackages = !!(layout && layout.mode === "packages" && (pkg.packages || []).length);
    const [libraryAssets, connectors, targetPackages] = await Promise.all([
      FlowModules.listAssets({ flowFetch, orgId, packageId: null }).catch(() => []),
      listConnectors({ flowFetch, orgId }).catch(() => []),
      byPackages ? listPackages({ flowFetch, orgId }) : Promise.resolve([])
    ]);

    // Exported packages -> target package (existing id or "new:<id>").
    const packages = byPackages ? pkg.packages.map((p) => {
      const existing = targetPackages.find((t) => String(t.name).toUpperCase() === String(p.name).toUpperCase()) || null;
      const options = existing ? ["use", "create"] : ["create"];
      const wanted = layout.packageChoices && layout.packageChoices[p.id];
      const choice = options.includes(wanted) ? wanted : options[0];
      return {
        source: { id: p.id, name: p.name }, existing, options, choice,
        newName: copyName(p.name, targetPackages), target: choice === "use" ? existing.id : `new:${p.id}`
      };
    }) : [];
    const packageTarget = new Map(packages.map((p) => [p.source.id, p.target]));
    const targetOf = (asset) => {
      if (asset.packageId === null) return null; // App Library assets stay in the App Library
      if (byPackages && packageTarget.has(asset.packageId)) return packageTarget.get(asset.packageId);
      return packageId || null; // (a package dependency outside the exported packages can't exist)
    };

    const lists = new Map(); // target package id -> its assets
    const listFor = async (target) => {
      if (!target) return libraryAssets;
      if (target.startsWith("new:")) return [];
      if (!lists.has(target)) lists.set(target, listAssetsAndProducts({ flowFetch, orgId, packageId: target }));
      return lists.get(target);
    };

    const rootIds = rootIdsOf(pkg);
    const takenNames = new Map(); // target -> Set of names, so new flow names stay distinct
    const assets = await Promise.all(dependencyOrder(pkg).map(async (id) => {
      const asset = pkg.assets[id];
      const isRoot = rootIds.includes(id) && !isModule(asset);
      const target = targetOf(asset);
      const own = await listFor(target);
      const existing = target ? findMatch(asset, own, libraryAssets) : findMatch(asset, [], libraryAssets);
      let sameCode = null;
      if (existing && isModule(asset)) {
        sameCode = await readModuleSource({ flowFetch, orgId, assetId: existing.id, versionId: existing.mainBranch.headVersionId })
          .then((code) => code === asset.source)
          .catch(() => null);
      }
      const ifsProjection = isModule(asset) ? ifsProjectionOf(asset.source) : null;
      return {
        id, name: asset.name, type: asset.type, isRoot, ifsProjection, targetPackage: target,
        existing: existing ? { id: existing.id, name: existing.name, location: existing.location } : null,
        sameCode,
        ...choicesFor({ isRoot, existing, targetLocation: target ? "package" : "library", ifs: !!ifsProjection })
      };
    }));
    // Names for exported flows created new: free in their target, and distinct from each other.
    for (const row of assets) {
      if (!row.isRoot) continue;
      const key = row.targetPackage || "";
      if (!takenNames.has(key)) takenNames.set(key, new Set());
      row.newName = copyName(row.name, await listFor(row.targetPackage), takenNames.get(key));
    }
    const firstRoot = assets.find((row) => row.isRoot);
    return {
      assets,
      rootIds,
      layout: byPackages ? "packages" : "single",
      packages,
      targetPackages,
      rootName: firstRoot ? firstRoot.newName : null,
      connectors: (pkg.connectors || []).map((c) => {
        const match = connectors.find((t) => t.id === c.id) || connectors.find((t) => String(t.name).toUpperCase() === String(c.name).toUpperCase());
        return { source: c, targetId: match ? match.id : null };
      }),
      targetConnectors: connectors
    };
  }

  /** Verified live 2026-12-28: POST /packages answers 201 and needs icon and color too (without them 400 "Icon/Color field is required"). */
  async function createPackage({ flowFetch, orgId, name, description }) {
    const res = await flowFetch(`${API}/${orgId}/packages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, description: description || "", icon: "default", color: "#141635" })
    });
    if (!res.ok) await throwWithResponseBody(res, `Could not create package ${name}`);
    return res.json();
  }

  /** Apps, pages and automations are created through the package's products endpoint (the same
   *  call the Migration tab uses for apps), everything else through the assets endpoint. */
  async function createAsset({ flowFetch, orgId, packageId, asset, name }) {
    if (isProduct(asset)) {
      if (!packageId) throw new Error(`${asset.name} is an ${asset.type} and can only be created in a package, not in the App Library.`);
      const res = await flowFetch(`${API}/${orgId}/packages/${packageId}/products`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name || asset.name, description: asset.description || "", tagIds: [], icon: "default", color: asset.color || "#0A68FF", type: asset.type, showInClients: true })
      });
      if (!res.ok) await throwWithResponseBody(res, `Could not create ${asset.type} ${name || asset.name}`);
      return res.json();
    }
    const res = await flowFetch(FlowModules.assetsPath(orgId, packageId), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: name || asset.name,
        description: asset.description || "",
        color: asset.color || (isModule(asset) ? "#4031F8" : "#0A68FF"),
        type: asset.type,
        tagIds: []
      })
    });
    if (!res.ok) await throwWithResponseBody(res, `Could not create ${asset.type} ${name || asset.name}`);
    return res.json();
  }

  /** Imports `pkg` into orgId/packageId. `choices` maps a package asset id to "create" | "update"
   *  | "use" (default: planImport's); `connectorMap` maps a source connector id to a target
   *  connector id or null. Assets go in dependency order so every reference can be remapped to
   *  the target's ids. A new flow is saved with its COMPLETE data; an existing one (Update) gets only
   *  the difference as events, because the Designer save appends (see updateEvents). Modules and flows are both committed as a new version (user,
   *  2026-10-22). `generateCode(projectionName)` returns fresh module code from the
   *  target's IFS instance; it is required when any choice is "regenerate". */
  async function runImport({ flowFetch, pkg, orgId, packageId, layout, choices, connectorMap, rootName, names, generateCode, log }) {
    const plan = await planImport({ flowFetch, pkg, orgId, packageId, layout });
    for (const row of plan.assets) {
      const choice = (choices && choices[row.id]) || row.choice;
      if (!row.options.includes(choice)) throw new Error(`"${choice}" is not possible for ${row.name} in this target — nothing was changed.`);
      if (choice === "regenerate" && !generateCode) throw new Error(`Pick an IFS instance to generate ${row.name} from — nothing was changed.`);
    }
    const singleRoot = plan.assets.filter((row) => row.isRoot).length === 1;
    const newName = (row) => (names && names[row.id]) || (singleRoot && rootName) || row.newName;
    const targetConnectors = new Map(plan.targetConnectors.map((c) => [c.id, c]));
    const connectorsById = {};
    for (const row of plan.connectors) {
      const chosen = connectorMap && Object.prototype.hasOwnProperty.call(connectorMap, row.source.id) ? connectorMap[row.source.id] : row.targetId;
      connectorsById[row.source.id] = chosen ? targetConnectors.get(chosen) || null : null;
    }

    // Packages first: "new:<exported id>" -> the created package's id.
    const createdPackages = {};
    const packageResults = [];
    for (const p of plan.packages) {
      if (p.choice !== "create") {
        packageResults.push({ name: p.existing.name, choice: "use", targetId: p.existing.id });
        continue;
      }
      const exported = pkg.packages.find((x) => x.id === p.source.id) || {};
      const created = await createPackage({ flowFetch, orgId, name: p.newName, description: exported.description });
      if (log) log("Flow import: created package", p.newName, "->", created.id);
      createdPackages[`new:${p.source.id}`] = created.id;
      packageResults.push({ name: p.newName, choice: "create", targetId: created.id });
    }
    const resolve = (target) => (target && target.startsWith("new:") ? createdPackages[target] : target || null);

    const idMap = {}; // source asset id / version id -> target's
    const target = {}; // source asset id -> { id, headVersionId }
    const results = [];
    for (const row of plan.assets) {
      const asset = pkg.assets[row.id];
      const choice = (choices && choices[row.id]) || row.choice;
      // Generated before anything is created, so an IFS failure leaves no empty module behind.
      const code = choice === "regenerate" ? await generateCode(row.ifsProjection) : asset.source;
      const rowPackageId = resolve(row.targetPackage);
      let assetId;
      if (choice === "use" || choice === "update" || (choice === "regenerate" && row.existing)) {
        assetId = row.existing.id;
      } else {
        const created = await createAsset({ flowFetch, orgId, packageId: rowPackageId, asset, name: row.isRoot ? newName(row) : asset.name });
        assetId = created.id;
      }
      // Asset reads/commits go through the asset's own location: an App Library match has no package.
      const assetPackageId = choice !== "create" && row.existing && row.existing.location === "library" ? null : rowPackageId;
      if (log) log("Flow import:", choice, asset.type, asset.name, "->", assetId);

      if (choice !== "use") {
        if (isModule(asset)) {
          await FlowModules.commitModuleCode({ flowFetch, orgId, packageId: assetPackageId, assetId, flowScriptCode: code });
        } else {
          const designerData = await FlowDesignerTab.getDesignerData({ flowFetch, orgId, itemId: assetId });
          const assetsRefs = asset.designer.assets
            .filter((ref) => target[ref.assetId])
            .map((ref) => ({ ...ref, assetId: target[ref.assetId].id, assetVersion: target[ref.assetId].headVersionId }));
          const data = remap(asset.designer.data, idMap, connectorsById);
          // The save APPENDS events to the head version (swagger, confirmed live 2026-11-05), so
          // an existing flow gets only the difference: deletions of what the file leaves out, new
          // steps and arrows, changed step configurations. Never the full data again.
          const updating = choice === "update" && row.existing;
          const events = updating ? updateEvents(designerData.data, data) : data;
          const saved = { ...asset.designer, eTag: designerData.eTag, data: [] };
          if (!events.length) {
            if (log) log("Flow import:", asset.name, "already matches the file, nothing saved");
          } else {
            await FlowDesignerTab.saveDesignerAssets({ flowFetch, orgId, itemId: assetId, designerData: saved, assets: assetsRefs, events, withUpdates: true });
          }
          const after = await FlowDesignerTab.getDesignerData({ flowFetch, orgId, itemId: assetId });
          const kept = Array.isArray(after.data) ? after.data.length : 0;
          if (!updating && kept < data.length) {
            throw new Error(`${row.isRoot ? newName(row) : asset.name} was created, but Flow kept only ${kept} of its ${data.length} entries after the save. Nothing more was imported.`);
          }
          if (updating) {
            const check = checkReplaced(after.data, data);
            if (!check.ok) {
              throw new Error(`${asset.name} was updated, but afterwards ${check.missing} step(s)/arrow(s) from the file are missing and ${check.extra} not in the file are still there. Check the flow in the Designer. Nothing more was imported.`);
            }
          }
          // Save only, no commit: the validate / branch PUT / commit sequence left an imported flow
          // empty (Johannes, 2026-10-28), as it blanked apps in Commit Dependencies. Commit it in the
          // Designer until its own commit request is captured.
        }
      }
      const fresh = isProduct(asset)
        ? await getJson(flowFetch, `${API}/${orgId}/packages/${assetPackageId}/products/${assetId}`, `${asset.name}`)
        : await FlowModules.getModuleAsset({ flowFetch, orgId, packageId: assetPackageId, assetId });
      const headVersionId = fresh.mainBranch.headVersionId;
      target[row.id] = { id: assetId, headVersionId };
      idMap[row.id] = assetId;
      if (asset.versionId) idMap[asset.versionId] = headVersionId;
      for (const parent of Object.values(pkg.assets)) {
        for (const ref of (parent.designer && parent.designer.assets) || []) if (ref.assetId === row.id && ref.assetVersion) idMap[ref.assetVersion] = headVersionId;
      }
      results.push({ id: row.id, name: row.isRoot && choice === "create" ? newName(row) : asset.name, type: asset.type, choice, targetId: assetId, isRoot: row.isRoot });
    }
    const unmapped = plan.connectors.filter((row) => !connectorsById[row.source.id]).map((row) => row.source.name || row.source.id);
    const firstRoot = plan.assets.find((row) => row.isRoot) || plan.assets.find((row) => plan.rootIds.includes(row.id));
    return { rootId: firstRoot ? target[firstRoot.id].id : null, orgId, results, packages: packageResults, unmappedConnectors: unmapped };
  }

  const api = {
    FORMAT, FORMAT_VERSION,
    validatePackage, collectConnectors, ifsProjectionOf, remap, dependencyOrder, choicesFor, updateEvents, checkReplaced, listProducts, findMatch, copyName,
    listOrganisations, listPackages, createPackage, listConnectors, listPackageAssets, listAssetRefs, countAssetRefs, exportSelection, readModuleSource, exportFlow, exportAssets, planImport, runImport, rootIdsOf
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (typeof global !== "undefined") {
    global.FlowTransfer = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
