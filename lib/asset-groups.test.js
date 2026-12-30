const test = require("node:test");
const assert = require("node:assert/strict");
const AssetGroups = require("./asset-groups.js");

const assets = [
  { id: "e1", name: "Schedule Customers", type: "component" },
  { id: "f1", name: "Check Customer", type: "component" },
  { id: "f2", name: "Core", type: "component" },
  { id: "m1", name: "CustomerHandling", type: "module" },
  { id: "m2", name: "Orphan module", type: "module" },
  { id: "u1", name: "Log File", type: "component" }
];
const nodes = [...assets, { id: "a1", name: "Nightly", type: "automation" }];
const edges = [["a1", "e1"], ["e1", "f1"], ["f1", "f2"], ["f2", "m1"], ["e1", "m1"], ["f2", "f1"]]; // f2 -> f1 is a cycle

test("build: endpoint, fragment, module and unused sections, each asset once", () => {
  const s = Object.fromEntries(AssetGroups.build({ assets, nodes, edges }).map((x) => [x.key, x.items.map((i) => i.name)]));
  assert.deepEqual(s.endpoints, ["Schedule Customers"]);
  assert.deepEqual(s.fragments, ["Check Customer", "Core"]);
  assert.deepEqual(s.modules, ["CustomerHandling", "Orphan module"]);
  assert.deepEqual(s.unused, ["Log File"]);
});

test("build: an asset only used by timer automations is scheduled, one also used by a webhook automation is an endpoint", () => {
  const n = [...nodes, { id: "a2", name: "Hook", type: "automation" }].map((x) => (x.id === "a1" ? { ...x, timer: { interval: 1, unit: "hour" } } : x));
  const a = [...assets];
  const s1 = Object.fromEntries(AssetGroups.build({ assets: a, nodes: n, edges }).map((x) => [x.key, x.items.map((i) => i.name)]));
  assert.deepEqual(s1.scheduled, ["Schedule Customers"]);
  assert.deepEqual(s1.endpoints, []);
  const s2 = Object.fromEntries(AssetGroups.build({ assets: a, nodes: n, edges: [...edges, ["a2", "e1"]] }).map((x) => [x.key, x.items.map((i) => i.name)]));
  assert.deepEqual(s2.endpoints, ["Schedule Customers"]);
});

test("load: an automation whose design has a Timer event gets its interval", async () => {
  const flowFetch = async (path) => {
    const json = (b) => ({ ok: true, json: async () => b });
    if (path.endsWith("/packages/p/assets")) return json([{ id: "x", name: "X", type: "component" }]);
    if (path.endsWith("/assets/x/used-by")) return json([{ id: "a", name: "Auto", type: "automation", consistsOf: [{ id: "x", name: "X", type: "component" }] }]);
    if (path.endsWith("/items/a/designer")) return json({ data: [{ configuration: { triggerConfiguration: { interval: 15, unit: "minutes" } } }] });
    return json([]);
  };
  const data = await AssetGroups.load({ flowFetch, orgId: "o", packageId: "p", force: true });
  assert.deepEqual(data.nodes.find((n) => n.id === "a").timer, { interval: 15, unit: "minutes" });
});

test("build: an asset used only by an app or page is a fragment, not an endpoint", () => {
  const n = [{ id: "ap", name: "App", type: "application" }, { id: "c", name: "C", type: "component" }];
  const s = Object.fromEntries(AssetGroups.build({ assets: [{ id: "c", name: "C", type: "component" }], nodes: n, edges: [["ap", "c"]] }).map((x) => [x.key, x.items.length]));
  assert.equal(s.endpoints, 0);
  assert.equal(s.fragments, 1);
});

test("load: a timer configuration stored as a JSON string or with nested values is found", async () => {
  const mk = (cfg) => async (path) => {
    const json = (b) => ({ ok: true, json: async () => b });
    if (path.endsWith("/packages/p/assets")) return json([{ id: "x", name: "X", type: "component" }]);
    if (path.endsWith("/assets/x/used-by")) return json([{ id: "a", name: "Auto", type: "automation", consistsOf: [{ id: "x", name: "X", type: "component" }] }]);
    if (path.endsWith("/items/a/designer")) return json({ data: [{ configuration: cfg }] });
    return json([]);
  };
  const s = await AssetGroups.load({ flowFetch: mk(JSON.stringify({ triggerConfiguration: { interval: 2, unit: "hours" } })), orgId: "o", packageId: "p", force: true });
  assert.equal(s.nodes.find((n) => n.id === "a").timer.interval, 2);
  const n = await AssetGroups.load({ flowFetch: mk({ other: 1 }), orgId: "o", packageId: "p", force: true });
  assert.equal(n.nodes.find((x) => x.id === "a").timer, null);
});

test("build: an endpoint that other flows use keeps the count", () => {
  const e = [...edges, ["f1", "e1"]];
  const ep = AssetGroups.build({ assets, nodes, edges: e }).find((x) => x.key === "endpoints").items[0];
  assert.equal(ep.usedByFlows, 1);
  assert.equal(ep.usedByProducts, 1);
});

test("tree: automation on top, shared assets repeat, cycles end the branch", () => {
  const t = AssetGroups.tree({ assets, nodes, edges });
  assert.equal(t.roots.length, 1);
  const names = (n) => n.children.map((c) => c.name);
  assert.deepEqual(names(t.roots[0]), ["Schedule Customers"]);
  const e1 = t.roots[0].children[0];
  assert.deepEqual(names(e1), ["Check Customer", "CustomerHandling"]);
  const f1 = e1.children[0];
  assert.deepEqual(names(f1), ["Core"]);
  assert.deepEqual(names(f1.children[0]), ["CustomerHandling"]); // the f2 -> f1 cycle is not followed
  assert.deepEqual(t.unused.map((a) => a.name), ["Log File", "Orphan module"]);
});

test("load: reads the assets and builds edges from the nested used-by answers", async () => {
  const calls = [];
  const flowFetch = async (path) => {
    calls.push(path);
    const json = (b) => ({ ok: true, json: async () => b });
    if (path.endsWith("/packages/p/assets")) return json([{ id: "x", name: "X", type: "component" }, { id: "y", name: "Y", type: "module" }]);
    if (path.endsWith("/assets/y/used-by")) return json([{ id: "a", name: "Auto", type: "automation", consistsOf: [{ id: "x", name: "X", type: "component", consistsOf: [{ id: "y", name: "Y", type: "module" }] }] }]);
    return json([]);
  };
  const data = await AssetGroups.load({ flowFetch, orgId: "o", packageId: "p", force: true });
  assert.deepEqual(data.edges.sort(), [["a", "x"], ["x", "y"]]);
  assert.equal(calls.filter((c) => c.endsWith("/used-by")).length, 2);
});
