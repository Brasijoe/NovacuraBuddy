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
  assert.equal(data.failed, 0);
  assert.equal(calls.filter((c) => c.endsWith("/used-by")).length, 2);
});

test("load: a failing used-by is retried once, then counted as unknown with the reason", async () => {
  let n = 0;
  const flowFetch = async (path) => {
    const json = (b) => ({ ok: true, json: async () => b });
    if (path.endsWith("/packages/p/assets")) return json([{ id: "x", name: "X", type: "component" }]);
    n++;
    return { ok: false, status: 403, json: async () => [] };
  };
  const data = await AssetGroups.load({ flowFetch, orgId: "o", packageId: "p", force: true });
  assert.equal(data.failed, 1);
  assert.equal(data.why, "used-by answered 403");
  assert.equal(n, 2);
});
