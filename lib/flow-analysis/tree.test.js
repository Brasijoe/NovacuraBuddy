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
  for (const f of ["tree.js", "analysis.js", "render.js"]) vm.runInContext(read(f), ctx);
  return { ctx, calls, loader: ctx.NovacuraTree.createLoader("org") };
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const names = (n) => plain(n.children.map((c) => `${c.type}:${c.name}${c.ref ? "*" : ""}${c.unused ? " unused" : ""}`));
const html = (ctx, tree, mode) => ctx.NovacuraPanel.renderPanel(tree, ctx.NovacuraAnalysis.analyzeTree(tree, {}), mode);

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
