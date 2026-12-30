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

test("load: an automation with an enabled schedule in its settings gets a timer, one with only a webhook does not", async () => {
  const settings = {
    a: { e1: { webHook: { isEnabled: false }, schedule: { isEnabled: true, cronSchedule: { scheduleType: "Monthly", schedule: "30 12 * * 1#1" } } }, e2: { webHook: { isEnabled: false }, schedule: null } },
    h: { e1: { webHook: { isEnabled: true }, schedule: null } },
  };
  const flowFetch = async (path) => {
    const json = (b) => ({ ok: true, json: async () => b, text: async () => JSON.stringify(b) });
    if (path.endsWith("/packages/p/assets")) return json([{ id: "x", name: "X", type: "component" }]);
    if (path.endsWith("/assets/x/used-by")) return json([
      { id: "a", name: "Sched", type: "automation", consistsOf: [{ id: "x", name: "X", type: "component" }] },
      { id: "h", name: "Hook", type: "automation", consistsOf: [{ id: "x", name: "X", type: "component" }] }]);
    if (path.endsWith("/packages/p/products")) return json([{ id: "a", name: "Sched", type: "automation" }, { id: "h", name: "Hook", type: "automation" }]);
    const m = path.match(/apps\/(\w+)\/settings$/);
    if (m) return json(settings[m[1]]);
    return json([]);
  };
  const data = await AssetGroups.load({ flowFetch, orgId: "o", packageId: "p", envIds: ["e1", "e2"], force: true });
  assert.equal(data.nodes.find((n) => n.id === "a").timer.label, "Monthly");
  assert.equal(data.nodes.find((n) => n.id === "h").timer, null);
  assert.equal(data.nodes.find((n) => n.id === "h").webhook, true);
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
