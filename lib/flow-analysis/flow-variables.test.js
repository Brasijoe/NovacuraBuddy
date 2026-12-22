const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const U = require("./flow-variables.js");

const step = (id, stepType, label, configuration) => ({ type: "step-created", id, stepType, label, configuration });
const assign = (...pairs) => ({ type: "assignment-step-configuration", assignments: pairs.map(([targetVariableName, template]) => ({ targetVariableName, template })) });
const flow = (...steps) => ({ data: [step("s", "start", "Start", null), ...steps] });
const sql = (commandText) => ({ type: "machine-step-configuration", command: { type: "database-command", commandText } });

test("refsOf finds environment.<Name> in every kind of step and in modules", () => {
  const refs = U.refsOf({ name: "", type: "application", def: flow(
    step("a", "assignment", "Owner", assign(["AppOwner", "{environment.AppOwner}"], ["x", "{upper(environment.Mail) & environment.Doc}"])),
    step("m", "machine", "Read", sql("SELECT 1\nFROM {AppOwner}.a JOIN {AppOwner}.b -- environment.Old")),
    step("d", "decision", "Check", { type: "decision-step-configuration", routes: [{ label: "yes", conditions: { expression: "environment.Doc = 'a'" } }] }),
    step("t", "script", "Script", { type: "script-step-configuration", script: "let u = 'https://x' & environment.Mail;\n// environment.Mail\nmyenvironment.Nope; x.environment.Nope" })
  ) });
  assert.deepEqual(refs.map((r) => [r.step.id, r.name, !!r.commented]), [["a", "AppOwner", false], ["a", "Mail", false], ["a", "Doc", false], ["m", "Old", true], ["d", "Doc", false], ["t", "Mail", false], ["t", "Mail", true]]);
  assert.equal(refs[0].variable, "AppOwner");
  assert.equal(refs[0].variableUses, 2, "the two {AppOwner} in the SQL, not environment.AppOwner itself");
  assert.equal(refs[1].variable, undefined);
  for (const r of refs) assert.match(r.text.slice(...r.ranges[0]), /^environment\.\w+$/);
  assert.deepEqual(U.refsOf({ name: "", type: "module", source: "let f () = environment.Mail" }).map((r) => [r.where, r.name]), [["source", "Mail"]]);
});

const asset = (id, name, type, head, uses = []) => ({ id, name, type, mainBranch: { headVersionId: head, lastSavedDate: "d", versionInfo: { assets: uses.map((assetId) => ({ assetId })) } } });
function setup() {
  const defs = { app: flow(step("a", "assignment", "A", assign(["x", "{environment.Mail}"])), step("c", "component", "C", { type: "component-step-configuration", componentId: "comp" })), comp: flow(step("b", "assignment", "B", assign(["y", "{environment.doc}"], ["z", "{environment.Gone}"]))) };
  const w = { defs, reads: [], cache: null, prods: [asset("app", "App", "application", "1", ["comp", "mod"])], own: [asset("comp", "Comp", "component", "1"), asset("mod", "Mod", "module", "1"), asset("ph", "Phrases", "phrasebook", "1")], fail: {} };
  const read = (id, v) => { w.reads.push(id); return w.fail[id] ? Promise.reject(w.fail[id]) : Promise.resolve(v); };
  w.loader = { packages: async () => [{ id: "p", name: "Pack" }], products: async () => w.prods, packageAssets: async () => w.own, libraryAssets: async () => [asset("lib", "Lib", "module", "1")],
    productItemId: (p) => p.id, definition: (id) => read(id, structuredClone(defs[id])), moduleSource: (id) => read(id, "module source") };
  w.store = { get: async () => w.cache, set: async (v) => { w.cache = JSON.parse(JSON.stringify(v)); } };
  return w;
}
/* The ways up from an asset to what uses it: ["App › Comp"]. */
const ways = (res, id, below = "") => (res.parents[id] || []).flatMap((p) => { const w = res.nodes[p].name + below, up = ways(res, p, ` › ${res.nodes[p].name}${below}`); return up.length ? up : [w]; });
const vars = [{ name: "Mail" }, { name: "Doc", description: "Class" }, { name: "Unused" }];

test("scan reads each asset once, and later only the changed ones", async () => {
  const w = setup();
  const first = await U.scan(w.loader, w.store);
  assert.deepEqual(w.reads.sort(), ["app", "comp", "lib", "mod"]);
  assert.equal(first.checked, 4);
  assert.deepEqual(ways(first, "comp"), ["App"]);
  w.reads = [];
  assert.deepEqual((await U.scan(w.loader, w.store)).assets, first.assets);
  assert.deepEqual(w.reads, [], "nothing changed: no asset is read");
  w.own[0].mainBranch.headVersionId = "2";
  assert.equal((await U.scan(w.loader, w.store)).read, 1);
  assert.deepEqual(w.reads, ["comp"]);
  w.reads = [];
  await U.scan(w.loader, w.store, { fresh: true });
  assert.equal(w.reads.length, 4);
});

test("byVariable: unused, other upper/lower case; names missing from the list are left out", async () => {
  const w = setup(), rows = U.byVariable(vars, await U.scan(w.loader, w.store));
  assert.deepEqual(rows.map((r) => [r.name, r.uses, r.apps.map((a) => a.name)]), [["Mail", 1, ["App"]], ["Doc", 1, []], ["Unused", 0, []]]);
  assert.deepEqual(rows.map((r) => r.parts.map((a) => a.name)), [[], ["Comp"], []]);
});

test("an asset no application uses still counts as a use; only variables without any use are gray", async () => {
  const w = setup(); w.prods = [];
  const res = await U.scan(w.loader, w.store), html = U.renderVariables(vars, res);
  assert.match(html, /<b>Doc<\/b> <small>1 asset</);
  assert.match(html, /pu-asset unused"><b><a [^>]*>Comp<\/a>.*?not used</);
  assert.deepEqual([...html.matchAll(/fv-unused" data-text="(\w+)/g)].map((m) => m[1]), ["mail", "unused"]);
});

test("an application that only uses an asset reading the variable is shown under that asset, not counted", async () => {
  const w = setup(), html = U.renderVariables(vars, await U.scan(w.loader, w.store));
  assert.match(html, /<b>Mail<\/b> <small>1 application</);
  const doc = html.slice(html.indexOf("<b>Doc</b>"), html.indexOf("<b>Unused</b>"));
  assert.match(doc, /<small>1 asset</);
  assert.match(doc, /environment\.doc<\/mark>.*<details class="node"><summary>Used in</, "the step first, then what uses it, closed");
  assert.match(doc, /Used in<\/summary><div class="node-body"><div class="leaf"><a href="#" data-variable-item="app" data-package="p"[^>]*>App<\/a>/);
});

test("an asset is unused when no step uses it, although the application lists it", async () => {
  const comp = (w) => U.scan(w.loader, w.store).then((r) => [ways(r, "comp"), r.nodes.comp.unused]);
  const w = setup(), def = w.defs.app, call = def.data.pop();
  assert.deepEqual(await comp(w), [[], true], "listed only");
  def.data.push({ type: "subworkflow-created", id: "sub" }, { type: "subworkflow-changed", id: "sub", event: call });
  w.cache = null;
  assert.deepEqual(await comp(w), [["App"], false], "used in a sub flow");
  def.data.pop(); w.cache = null; w.fail.app = new Error("HTTP 422");
  assert.deepEqual(await comp(w), [["App"], false], "the application could not be read: not called unused");
});

test("usage follows the chain: what only an unused component uses is unused too", async () => {
  const w = setup(), src = w.loader.moduleSource;
  w.loader.moduleSource = (id) => src(id).then(() => "environment.Mail");
  const compDef = w.defs.comp;
  w.own[0].mainBranch.versionInfo.assets = [{ assetId: "mod" }];
  compDef.data.push(step("m", "script", "M", { type: "script-step-configuration", script: "Mod.send()" }));
  const mod = () => U.scan(w.loader, w.store).then((r) => [ways(r, "mod"), r.nodes.mod.unused]);
  assert.deepEqual(await mod(), [["App › Comp"], false]);
  w.defs.app.data.pop(); w.cache = null;
  assert.deepEqual(await mod(), [["Comp"], true]);
});

test("an asset that cannot be read is reported, and is read again next time", async () => {
  const w = setup(); w.fail.comp = Object.assign(new Error("HTTP 422"), { status: 422 });
  const res = await U.scan(w.loader, w.store);
  assert.deepEqual(res.failed.map((f) => f.name), ["Comp"]);
  const html = U.renderVariables(vars, res);
  assert.match(html, /1 asset could not be read/);
  assert.ok(!html.includes(">not used<"), "never 'not used' while something could not be read");
  w.fail = {}; w.reads = [];
  assert.match(U.renderVariables(vars, await U.scan(w.loader, w.store)), />not used</);
  assert.deepEqual(w.reads, ["comp"]);
});

test("an expired sign-in stops the check but keeps what was read", async () => {
  const w = setup(); w.fail.comp = Object.assign(new Error("expired"), { status: 401 });
  await assert.rejects(U.scan(w.loader, w.store), { status: 401 });
  w.fail = {}; w.reads = [];
  await U.scan(w.loader, w.store);
  assert.deepEqual(w.reads, ["comp"]);
});

test("hubContext recognises the Variables page", () => {
  const ctx = vm.createContext({ URL, decodeURIComponent });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "hub-context.js"), "utf8"), ctx);
  const at = (u) => JSON.parse(JSON.stringify(ctx.hubContext(`https://build.novacura.com/#/organization/o1/${u}`)));
  assert.deepEqual(at("variables"), { kind: "org", org: "o1", page: "variables" });
  assert.deepEqual(at("connectors"), { kind: "org", org: "o1" });
  assert.deepEqual(at("applications/package/p1"), { kind: "package", org: "o1", package: "p1" });
});
