const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");
const uses = (...ids) => ({ headVersionId: "1", versionInfo: { assets: ids.map(([assetId, usedIndirectly = false]) => ({ assetId, usedIndirectly })) } });
const entry = (id, name, type = "component", consistsOf = []) => ({ id, name, type, headVersionId: "1", location: { packageId: "p", packageName: "Pack" }, consistsOf });
const button = (id, type = 0) => ({ buttonId: 1, id, type, name: "Open" });
const content = (...configs) => ({ containers: [{ portlets: configs.map((c) => ({ title: "x", configuration: JSON.stringify(c) })) }] });

/* A package with two applications, a page that opens one of them (and one of another package), an automation, and an asset nobody uses. */
function setup(over = {}) {
  const calls = [];
  const products = {
    p: [{ id: "app1", name: "App 1", type: "application", mainBranch: uses(["c1"], ["c2"]) }, { id: "app2", name: "App 2", type: "application", mainBranch: uses() },
      { id: "pg", name: "Page", type: "page", mainBranch: uses(["c2"], ["c3", true]) }, { id: "au", name: "Auto", type: "automation", mainBranch: uses(["run"], ["c3", true]) }],
    q: [{ id: "far", name: "Far app", type: "application", mainBranch: uses() }]
  };
  const step = (componentId) => ({ type: "step-created", id: `s${componentId}`, stepType: "component", label: "C", configuration: { componentId } });
  const defs = { app1: { name: "App 1", itemType: "application", packageInfo: { id: "p" }, data: [step("c1")] }, app2: { name: "App 2", itemType: "application", packageInfo: { id: "p" }, data: [] } };
  const consists = { app1: [entry("c1", "C1"), entry("c2", "C2")], pg: [entry("c2", "C2", "component", [entry("c3", "C3")])], au: [entry("run", "Runner", "component", [entry("c3", "C3")])] };
  const H = {
    getPackages: async () => [{ id: "p", name: "Pack" }, { id: "q", name: "Other" }],
    getProducts: async (o, p) => products[p],
    getPackageAssets: async () => ["c1", "c2", "c3", "run", "loose"].map((id) => ({ id, name: id, type: "component", mainBranch: uses() })),
    getItemDefinition: async (o, id) => { if (["pg", "au"].includes(id)) throw Object.assign(new Error("HTTP 422"), { status: 422 }); return defs[id] || { name: id, itemType: "component", data: [] }; },
    getProductConsistsOf: async (o, p, id) => consists[id] || [],
    getAssetConsistsOf: async () => [],
    getEnvironments: async () => [{ id: "test", type: 1 }, { id: "dev", type: 0 }],
    getPortalPageContent: async () => content({ customButtonsConfiguration: { buttons: [button("APP1"), button("far"), button("c1", 1)] }, dataComponent: { id: "c2", type: 1 } }),
    ...over
  };
  for (const k of Object.keys(H)) { const fn = H[k]; H[k] = (...a) => { calls.push(`${k}:${a.slice(1).join(":")}`); return fn(...a); }; }
  const ctx = vm.createContext({ console, structuredClone, NovacuraHub: H });
  ctx.globalThis = ctx;
  for (const f of ["tree.js", "analysis.js", "diff.js", "search.js", "render.js"]) vm.runInContext(read(f), ctx);
  return { ctx, calls, loader: ctx.NovacuraTree.createLoader("org") };
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const names = (n) => plain(n.children.map((c) => `${c.type}:${c.name}${c.ref ? "*" : ""}${c.unused ? " unused" : ""}`));
const html = (ctx, tree, mode) => ctx.NovacuraPanel.renderPanel(tree, ctx.NovacuraAnalysis.analyzeTree(tree, {}), mode);

const cards = (out) => { const i = out.indexOf('id="hierarchy"'), j = out.indexOf('id="cloud"'); return [out.slice(i, j), out.slice(j)]; }; // [hierarchy, IFS Cloud card and the rest]

test("package: pages list components and the applications they open, automations the component they run", async () => {
  const { ctx, loader, calls } = setup(), t = await loader.packageTree("p", null, { opens: true });
  assert.deepEqual(names(t), ["application:App 1", "application:App 2", "automation:Auto", "page:Page", "component:loose unused"]);
  assert.deepEqual(names(t.children[3]), ["component:C2", "application:App 1*", "application:Far app*"]);
  assert.deepEqual(names(t.children[2]), ["component:Runner"]);
  assert.deepEqual(calls.filter((c) => /Portal/.test(c)), ["getPortalPageContent:dev:pg"], "one call per page");
  assert.doesNotMatch(html(ctx, t, "package"), /Used in portal pages/);
});

test("application: an asset its steps skip but a page uses is \"not used here\", without extra calls", async () => {
  const { ctx, loader, calls } = setup(), t = await loader.itemTree("app1", undefined, { opens: true });
  assert.match(html(ctx, t, "item"), /not used here/);
  assert.ok(!calls.some((c) => /Portal|Environments/.test(c)));
});

test("a page or automation opened from the organisation is not read from the designer", async () => {
  const { loader, calls } = setup();
  assert.deepEqual(names((await loader.itemTree("au", "p", { opens: true })).children[0]), ["component:Runner"]);
  assert.deepEqual(names((await loader.itemTree("pg", "p", { opens: true })).children[0]), ["component:C2", "application:App 1*", "application:Far app*"]);
  assert.ok(!calls.some((c) => /^getItemDefinition:(au|pg)/.test(c)));
  assert.deepEqual(plain((await loader.orgOverview())[1].apps.map((a) => a.id)), ["app1", "app2", "au", "pg"]);
});

test("a page that cannot be read keeps its components and says so", async () => {
  const { ctx, loader } = setup({ getPortalPageContent: async () => { throw Object.assign(new Error("No access"), { status: 403 }); } });
  const t = await loader.packageTree("p", null, { opens: true });
  assert.deepEqual(names(t.children[3]), ["component:C2"]);
  assert.match(html(ctx, t, "package"), /could not be read: No access/);
});

test("an asset an automation only lists is not called unused", async () => {
  const { loader } = setup({ getProductConsistsOf: async (o, p, id) => (id === "au" ? [entry("run", "Runner")] : []) });
  assert.ok(names(await loader.packageTree("p")).includes("component:c3"));
});

test("IFS Cloud projections and calls are one card with both lists and one pair of export buttons", async () => {
  const { ctx } = setup();
  const src = '/*\n#importSource("/main/ifsapplications/projection/v1/OrderHandling.svc")\n*/\nlet OrderSet = 1;';
  const app = { name: "App", type: "application", id: "a", def: { data: [{ type: "module-added", name: "Orders" }, { type: "step-created", id: "s", stepType: "script", label: "Get", configuration: { type: "script-step-configuration", script: "Orders.OrderSet" } }] }, children: [{ name: "Orders", type: "module", id: "m", source: src, def: null, children: [] }] };
  const root = { name: "root", type: "root", def: null, source: null, children: [app] }, out = html(ctx, root, "package");
  assert.equal(out.match(/<h2>IFS Cloud: projections/g).length, 1);
  assert.equal(out.match(/data-export="xlsx"/g).length, 1);
  for (const t of ['data-pane="projection"', 'data-pane="flow"', "data-type-filter", "OrderSet"]) assert.ok(out.includes(t), t);
});

test("the search does not read the pages' content", async () => {
  const { loader, calls } = setup();
  await loader.packageTree("p");
  assert.ok(!calls.some((c) => /Portal|Environments/.test(c)));
});

/* Two modules called "Orders" (library and package, both for the projection OrderHandling, made for different IFS versions) and one module "Util"
   that App A has in an older version than App B. The component runs in both applications. */
const ifs = (v, ...fns) => `/*\n#importSource("/main/ifsapplications/projection/v1/OrderHandling.svc")\nIFS Cloud ${v} (${v}.1).\n*/\n${fns.map((f) => `function ${f}() { GetResponse(x) }`).join("\n")}`;
const listed = (id, name) => ({ id, name, type: "module" });
function twins(over = {}) {
  const sources = { "m1:c3": ifs("24.1", "GetOrder"), "m2:c3": ifs("25.2", "GetOrder", "GetLine"), "u:c1": "function Old() {}", "u:c2": "function New() {}" };
  const script = (id, text) => ({ type: "step-created", id, stepType: "script", label: id, configuration: { type: "script-step-configuration", script: text } });
  const link = (assetId, assetVersion) => ({ assetId, assetVersion, usedIndirectly: false });
  const app = (name, assets, ...data) => ({ name, itemType: "application", packageInfo: { id: "p" }, headVersionId: name, assets, data });
  const defs = {
    a: app("App A", [link("m1", "c3"), link("u", "c1"), link("c", "cc")], script("s1", "Orders.GetOrder()\nUtil.Old()"), { type: "step-created", id: "cs", stepType: "component", label: "C", configuration: { componentId: "c" } }),
    b: app("App B", [link("m2", "c3"), link("u", "c2"), link("c", "cc")], script("s1", "Orders.GetOrder()\nOrders.GetLine()\nUtil.New()"), { type: "step-created", id: "cs", stepType: "component", label: "C", configuration: { componentId: "c" } }),
    c: { name: "Comp", itemType: "component", headVersionId: "ch", assets: [link("m2", "c3")], data: [script("s2", "open Orders\nlet x = GetLine()")] }
  };
  const mod = (id, name, location) => ({ id, name, type: "module", headVersionId: "head", location, consistsOf: [] });
  const m1 = mod("m1", "Orders", null), m2 = mod("m2", "Orders", { packageId: "p", packageName: "Pack" }), u = mod("u", "Util", null), c = { id: "c", name: "Comp", type: "component", headVersionId: "ch", location: null, consistsOf: [m2] };
  const s = setup({
    getProducts: async (o, p) => (p === "p" ? [{ id: "a", name: "App A", type: "application", mainBranch: uses() }, { id: "b", name: "App B", type: "application", mainBranch: uses() }] : []),
    getPackageAssets: async () => [listed("m2", "Orders")], getLibraryAssets: async () => [listed("m1", "Orders"), listed("u", "Util")], getItemDefinition: async (o, id) => defs[id], getProductConsistsOf: async (o, p, id) => ({ a: [m1, u, c], b: [m2, u, c] })[id],
    getModuleXml: async (o, id, v) => { if (v === "head") return "function Draft() {}"; return sources[`${id}:${v}`]; }, moduleSourceFromXml: (x) => x,
    getVersionsBatch: async (o, list) => list.map((x) => ({ ...x, number: x.versionId.slice(1) })), ...over
  });
  return { ...s, defs, link, load: (opts = { versions: true }) => s.ctx.NovacuraTree.createLoader("org", () => {}, opts).packageTree("p") };
}
const mods = (n) => plain(n.children.filter((x) => x.type === "module").map((x) => [x.id, x.version, x.number || "", !!x.unused]));

test("each flow has its own module of a shared name, in the version it is linked to", async () => {
  const { ctx, calls, load } = twins(), t = await load(), out = html(ctx, t, "package");
  assert.deepEqual(mods(t.children[0]), [["m1", "c3", "3", false], ["u", "c1", "1", false]]);
  assert.deepEqual(mods(t.children[1]), [["m2", "c3", "3", false], ["u", "c2", "2", false]]);
  assert.equal(calls.filter((c) => c.startsWith("getVersionsBatch")).length, 1, "one call for all version numbers");
  assert.ok(!calls.some((c) => /getModuleXml:.*:head/.test(c)), "the current version is not loaded too");
  const tree = out.slice(out.indexOf('id="hierarchy"'), out.indexOf('id="cloud"')).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(tree, /Orders mod library v3 IFS 24\.1\.1/);
  assert.match(tree, /Orders mod Pack v3 IFS 25\.2\.1/);
  assert.match(tree, /Util mod v1 .*Util mod v2/);
});

test("IFS Cloud: a projection is listed per module and IFS version, with the right flows", async () => {
  const { ctx, load } = twins(), t = await load(), A = ctx.NovacuraAnalysis, res = A.analyzeTree(t, {}), a = A.aggregate(res.unique, res.nodes);
  assert.deepEqual(plain([...a.projections.values()].map((e) => [e.name, e.version, e.module, [...e.users].map((u) => A.unK(u)[0]), [...e.versions.values()].map((v) => [...v])])), [
    ["OrderHandling", "24.1.1", "Orders (library)", ["App A"], [["v3"]]], ["OrderHandling", "25.2.1", "Orders (Pack)", ["Comp", "App B"], [["v3"], ["v3"]]]]);
  const rows = A.apiFunctionRows(res.unique, res.nodes);
  assert.deepEqual(plain(rows.map((r) => [r[0], r[4], r[5], r[6], ...A.moduleCells(r)])), [
    ["App A", "OrderHandling", "GetOrder", 1, "24.1.1", "Orders (library)", "v3"], ["App B", "OrderHandling", "GetLine", 1, "25.2.1", "Orders (Pack)", "v3"],
    ["App B", "OrderHandling", "GetOrder", 1, "25.2.1", "Orders (Pack)", "v3"], ["Comp", "OrderHandling", "GetLine", 1, "25.2.1", "Orders (Pack)", "v3"]], "the component is counted once, though both applications use it");
  assert.match(A.usageCounts(rows), /^1 projections/);
  assert.equal(a.modules, 3);
});

test("the IFS Cloud card opens each flow in the designer, also flows that share a name", async () => {
  const s = twins();
  s.defs.b.name = "App A";
  const out = html(s.ctx, await s.load(), "package"), card = out.slice(out.indexOf('id="cloud"'), out.indexOf('id="phrases"'));
  const opens = (pane) => [...card.split(`data-pane="${pane}"`)[1].split('class="pane"')[0].matchAll(/class="open-link" data-goto-item="(\w+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(opens("projection"), ["a", "b", "c"]);
  assert.deepEqual(opens("flow"), ["a", "b", "c"]);
});

/* App A: "Gone" is added but exists nowhere, "Orders2" is gone while another module has its name, a removed module, and "PartHandling" only in a script. */
function withMissing(over) {
  const s = twins({ getPackageAssets: async () => [listed("new", "Orders2"), listed("m2", "Orders")], getLibraryAssets: async () => [listed("m1", "Orders"), listed("u", "Util")], ...over });
  const add = (name, moduleId) => ({ type: "module-added", name, moduleId });
  s.defs.a.data.push(add("Orders", "m1"), add("Gone", "g"), add("Orders2", "old"), add("Removed", "r"), { type: "module-removed", moduleId: "r" },
    { type: "step-created", id: "s9", stepType: "script", label: "Parts", configuration: { type: "script-step-configuration", script: 'open PartHandling\nopen Seq;\n// open NoHandling\nGone.GetX()\nHTTP.Get("/main/ifsapplications/projection/v1/ShopHandling.svc/A()")' } });
  return s;
}

test("a module that is in neither the package nor the library is not found, with its flows and calls", async () => {
  const s = withMissing(), t = await s.load(), A = s.ctx.NovacuraAnalysis, res = A.analyzeTree(t, {}), out = html(s.ctx, t, "package");
  assert.deepEqual(plain(t.children[0].children.filter((c) => c.missing).map((c) => [c.name, !!c.sameName, !!c.notAdded])), [["Gone", false, false], ["Orders2", true, false], ["PartHandling", false, true]]);
  const rows = A.apiFunctionRows(res.unique, res.nodes);
  assert.deepEqual(plain(rows.filter((r) => r[3] === "Not found").map((r) => [r[0], r[4], r[5], r[6]])), [["App A", "Gone", "GetX", 1], ["App A", "Orders2", "", 0], ["App A", "PartHandling", "", 1]]);
  assert.match(A.usageCounts(rows), /^1 projections .*uses, 3 modules not found$/);
  assert.ok(!/not found|Gone|PartHandling/.test(cards(out)[0]), "not in the hierarchy");
  assert.match(out, /<code>Gone<\/code> <small>module<\/small> <span[^>]*#c62828[^>]*>not found/);
  assert.equal(s.calls.filter((c) => /LibraryAssets|PackageAssets/.test(c)).length, 2, "each list is read once");
});

test("a module that consists-of names but neither list has is not found, also when its source can be read", async () => {
  for (const [xml, kind] of [[{}, "Read"], [{ getModuleXml: async () => { throw Object.assign(new Error("HTTP 404"), { status: 404 }); } }, "Not found"]]) {
    const s = twins({ getPackageAssets: async () => [], ...xml }), t = await s.load(), A = s.ctx.NovacuraAnalysis, res = A.analyzeTree(t, {}), rows = A.apiFunctionRows(res.unique, res.nodes);
    assert.ok(t.children[1].children[0].missing && !t.children[1].children[0].error && !t.children[0].children[0].missing);
    assert.deepEqual(plain(rows.filter((r) => r[13]).map((r) => [r[0], r[3], r[5]])), [["App B", kind, "GetLine"], ["App B", kind, "GetOrder"], ["Comp", kind, kind === "Read" ? "GetLine" : ""]]);
    assert.match(A.usageCounts(rows), /1 module not found$/);
    const [tree, card] = cards(html(s.ctx, t, "package"));
    assert.match(card, /it is in package Pack/);
    assert.ok(!/not found/.test(tree) && (tree.match(/data-name="orders"/g) || []).length === 1, "only the one that is found is in the hierarchy");
  }
});

test("a component of another package is checked against the package of the application above it", async () => {
  const s = twins({ getPackages: async () => [{ id: "p", name: "Pack" }, { id: "q", name: "Other" }], getPackageAssets: async (o, p) => (p === "q" ? [listed("m2", "Orders")] : []) });
  s.defs.c.packageInfo = { id: "q" };
  const t = await s.load(), comp = (x) => x.children.find((c) => c.type === "component");
  assert.ok(comp(t.children[0]).children[0].missing);
  const alone = await s.ctx.NovacuraTree.createLoader("org", () => {}, { versions: true }).itemTree("c");
  assert.ok(!alone.children[0].children.some((c) => c.missing), "opened by itself: its own package");
});

test("a script that opens a module nobody has: any name, but not Flow's own modules or other texts", async () => {
  const s = twins();
  s.defs.a.data.push({ type: "step-created", id: "z", stepType: "script", label: "z", configuration: { type: "script-step-configuration", script: "open Seq;\nopen Json\nopen FrameworkServices;\nlet a = PartHandling.Reference_Part" } },
    { type: "step-created", id: "z2", stepType: "user", label: "z2", configuration: { type: "user-step-configuration", text: "Open orders\nOpen Orderlist" } });
  assert.deepEqual(plain((await s.load()).children[0].children.filter((c) => c.missing).map((c) => c.name)).sort(), ["FrameworkServices", "PartHandling"]);
});

test("a list that cannot be read, or a module that cannot be read, is never \"not found\"", async () => {
  const no = async () => { throw Object.assign(new Error("No access"), { status: 403 }); };
  for (const s of [withMissing({ getLibraryAssets: no }), withMissing({ getPackageAssets: no })]) {
    const t = await s.load(), out = html(s.ctx, t, "package");
    assert.ok(!t.children[0].children.some((c) => c.missing));
    assert.match(cards(out)[1], /Could not check if all modules exist in \d flows?<[\s\S]*No access/);
    assert.ok(!/Could not check/.test(cards(out)[0]));
  }
  const s = twins({ getModuleXml: no }), t = await s.load();
  assert.ok(!t.children[0].children.some((c) => c.missing));
});

test("a module that exists but is left out by consists-of is added to the hierarchy", async () => {
  const s = withMissing({ getLibraryAssets: async () => [listed("m1", "Orders"), listed("u", "Util"), { id: "g", name: "Gone", type: "module", mainBranch: { headVersionId: "head", latestCommitted: { id: "c9" } } }], getModuleXml: async () => "function GetX() {}" }), t = await s.load();
  const g = t.children[0].children.find((c) => c.id === "g");
  assert.deepEqual([g.missing, g.source, g.version, g.place], [undefined, "function GetX() {}", "c9", "library"]);
});

test("two modules of the same name in one flow: a call belongs to the one that declares the function", async () => {
  const s = twins();
  s.defs.a.assets.push(s.link("m2", "c3"));
  s.defs.a.data[0].configuration.script = "Orders.GetLine()";
  const t = await s.load(), app = t.children[0];
  app.children.push(structuredClone(t.children[1].children.find((c) => c.id === "m2")));
  s.ctx.NovacuraAnalysis.analyzeTree(t, {});
  assert.deepEqual(mods(app).map((m) => [m[0], m[3]]), [["m1", true], ["u", true], ["m2", false]]);
});

test("a linked version that cannot be read falls back to the current one and says so; no version numbers is no failure", async () => {
  const fail = (m) => { throw Object.assign(new Error(m), { status: 404 }); };
  const { ctx, load } = twins({ getModuleXml: async (o, id, v) => (v === "head" ? "function Draft() {}" : fail("HTTP 404")), getVersionsBatch: async () => fail("x") }), t = await load();
  assert.equal(t.children[0].children[0].source, "function Draft() {}");
  assert.match(html(ctx, t, "package"), /version c3.*could not be read/s);
});

test("a tree loaded for the search gets the linked versions afterwards (organisation scan)", async () => {
  const { load, loader } = twins(), t = await load({});
  assert.equal(t.children[0].children[1].source, "function Draft() {}");
  await loader.moduleVersions(t);
  assert.deepEqual(plain(t.children.map((c) => c.children[1].source)), ["function Old() {}", "function New() {}"]);
});
