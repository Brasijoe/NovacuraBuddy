const test = require("node:test");
const assert = require("node:assert/strict");
const A = require("./analysis.js");
const D = require("./diff.js");
const S = require("./search.js");
const X = require("./export.js");
const FX = require("./flow-export.js");

const step = (id, stepType, label, configuration) => ({ type: "step-created", id, stepType, label, configuration: configuration || {} });
const arrow = (id, from, to) => ({ type: "arrow-created", id, fromStep: from, toStep: to, arrowKind: "sequence" });
const data = (sql) => [
  { type: "languages-modified", languages: ["en", "de"] },
  { type: "phrase-added", key: "Hello", defaultValue: "Hello", translations: { en: "Hello", de: "Hallo" } },
  { type: "phrase-added", key: "Unused", defaultValue: "Never used", translations: { en: "Never used" } },
  step("s", "start", "Start"),
  step("m", "machine", "Read", { type: "machine-step-configuration", targetVariableName: "r", command: { type: "database-command", commandType: "query", commandText: sql, runAsTemplate: "IFSAPP", connector: { name: "IFS", type: "Database.IFS10" } } }),
  step("sc", "script", "Api", { type: "script-step-configuration", connector: { name: "R", type: "Http.Rest" }, script: "Customer_Order_API.Get_State(1)\nClient_SYS.Get_Key()" }),
  step("u", "user", "Ask", { type: "user-step-configuration", title: "Enter the order", buttons: [{ label: "{Phrase.Hello}" }] }),
  step("x", "assignment", "Detached", { type: "assignment-step-configuration", assignments: [] }),
  step("e", "end", "End"),
  arrow("a1", "s", "m"), arrow("a2", "m", "sc"), arrow("a3", "sc", "u"), arrow("a4", "u", "e")
];
const def = (sql) => ({ name: "App", itemType: "application", headVersionId: "v1", data: data(sql) });

const projection = (a, name) => [...a.projections.values()].find((e) => e.name === name);

test("analyzeDefinition finds issues, views, APIs, phrases and detached steps", () => {
  const m = A.analyzeDefinition(def("SELECT * FROM customer_order_line_tab"), new Set(), { ignoreSys: true });
  assert.equal(m.unconnected, 1);
  assert.ok(m.issues.some((i) => i.msg === "SELECT * used"));
  assert.ok(m.issues.some((i) => i.msg.startsWith("Steps not connected")));
  assert.ok(m.views.has("CUSTOMER_ORDER_LINE_TAB"));
  assert.ok(m.apis.has("CUSTOMER_ORDER_API"));
  assert.ok(!m.apis.has("CLIENT_SYS"), "_SYS packages are ignored on request");
  assert.deepEqual(m.unused, ["Unused"]);
  assert.equal(m.missing.length, 1);
  assert.ok(m.hardcoded.some((h) => h[3] === "Enter the order"));
  assert.equal(m.apps10, true);
});

test("analyzeTree and apiFunctionRows count APPs10 usage per flow", () => {
  const root = { name: "root", type: "root", children: [{ name: "App", type: "application", id: "a", def: def("SELECT a FROM customer_order_line_tab"), children: [] }] };
  const res = A.analyzeTree(root, { ignoreSys: false });
  const rows = A.apiFunctionRows(res.unique);
  assert.ok(rows.some((r) => r[3] === "Table" && r[4] === "CUSTOMER_ORDER_LINE_TAB"));
  assert.ok(rows.some((r) => r[3] === "API" && r[4] === "CLIENT_SYS"));
  assert.match(A.usageCounts(rows), /APIs/);
});

test("diffFlows reports a changed step field and a script line diff", () => {
  const r = D.diffFlows(def("SELECT a FROM t"), def("SELECT b FROM t"));
  assert.equal(r.steps.changed.length, 1);
  assert.equal(r.steps.changed[0].step.label, "Read");
  assert.equal(r.total, 1);
  assert.deepEqual(D.lineDiff("a\nb", "a\nc").map((o) => o[0]), [" ", "-", "+"]);
});

test("searchTree finds text in step configurations and phrases, with the step id", () => {
  const root = { name: "root", type: "root", children: [{ name: "App", type: "application", id: "a", def: def("SELECT a FROM customer_order_line"), children: [] }] };
  const res = S.searchTree(root, "customer_order_line");
  assert.equal(res.assets.length, 1);
  assert.equal(res.assets[0].hits[0].step.id, "m");
  assert.equal(S.searchTree(root, "hallo", { matchCase: true }).total, 0);
  assert.equal(S.searchTree(root, "hallo").total, 1);
});

test("toCsv, toXlsx and zip produce files with the right signatures", () => {
  assert.ok(X.toCsv(["a"], [["x,y"]]).includes('"x,y"'));
  const xlsx = X.toXlsx([["Overview", ["A"], [["1"]]]]);
  assert.equal(String.fromCharCode(xlsx[0], xlsx[1]), "PK");
  const files = FX.filesFromTree({ name: "App", type: "application", id: "a", def: def("x"), children: [{ name: "Mod", type: "module", source: "code", children: [] }] });
  assert.deepEqual(Object.keys(files).sort(), ["App/App.json", "App/Mod/Mod.flowscript", "export-info.json"]);
});

test("projections list the module functions used and the step per flow", () => {
  const src = '/*\n#importSource("/main/ifsapplications/projection/v1/CustomerOrderHandling.svc")\n*/\nfunction GetCustomerOrder() {}';
  const flow = { type: "module-added", name: "Co" };
  const d = { data: [flow, step("s", "start", "Start"), step("x", "script", "Get customer order", { type: "script-step-configuration", connector: { name: "R", type: "Http.Rest" }, script: "let a = Co.CustomerOrderSet()" }), arrow("ar", "s", "x")] };
  const root = { name: "root", type: "root", children: [{ name: "App", type: "application", id: "a", def: d, children: [{ name: "Co", type: "module", source: src, children: [] }] }] };
  const res = A.analyzeTree(root, {});
  const a = A.aggregate(res.unique, res.nodes);
  const entry = projection(a, "CustomerOrderHandling");
  const calls = entry.calls.get([...entry.users][0]);
  assert.deepEqual([...calls.fns.get("CustomerOrderSet").values()].map((x) => [x.id, x.label]), [["x", "Get customer order"]]);
  assert.equal(calls.id, "a");
});

test("opened modules and non-script steps count as using a module function", () => {
  const src = '/*\n#importSource("/main/ifsapplications/projection/v1/CustomerOrderHandling.svc")\n*/\nfunction GetCustomerOrder() {}\nfunction Other() {}';
  const d = { data: [{ type: "module-added", name: "Co" }, step("s", "start", "Start"),
    step("x", "script", "Open one", { type: "script-step-configuration", connector: { name: "R", type: "Http.Rest" }, script: "open Co\nlet a = GetCustomerOrder()" }),
    step("y", "assignment", "Assign", { type: "assignment-step-configuration", assignments: [{ variable: "v", expression: "Co.Other()" }] }),
    arrow("a1", "s", "x"), arrow("a2", "x", "y")] };
  const root = { name: "root", type: "root", children: [{ name: "App", type: "application", id: "a", def: d, children: [{ name: "Co", type: "module", source: src, children: [] }] }] };
  const a = A.aggregate(...(([r]) => [r.unique, r.nodes])([A.analyzeTree(root, {})]));
  const fns = projection(a, "CustomerOrderHandling").calls.get([...projection(a, "CustomerOrderHandling").users][0]).fns;
  assert.deepEqual([...fns.keys()].sort(), ["GetCustomerOrder", "Other"]);
});

test("a set declared with let in an opened module is listed with its step", () => {
  const src = '/*\n#importSource("/main/ifsapplications/projection/v1/ShipmentHandlingUnitStructureHandling.svc")\n*/\nlet ShipmentReservHandlUnitSet = 1;\nfunction GetX() {}';
  const d = { data: [{ type: "module-added", name: "ShipmentHandlingUnitStructureHandling" }, step("s", "start", "Start"),
    step("x", "script", "Get contents", { type: "script-step-configuration", connector: { name: "R", type: "Http.Rest" }, script: "Open ShipmentHandlingUnitStructureHandling;\nopen Seq;\nlet contents = select A from ShipmentReservHandlUnitSet where B = 1;" }), arrow("a1", "s", "x")] };
  const root = { name: "root", type: "root", children: [{ name: "App", type: "application", id: "a", def: d, children: [{ name: "ShipmentHandlingUnitStructureHandling", type: "module", source: src, children: [] }] }] };
  const res = A.analyzeTree(root, {});
  const a = A.aggregate(res.unique, res.nodes);
  const e = projection(a, "ShipmentHandlingUnitStructureHandling");
  assert.deepEqual([...e.calls.get([...e.users][0]).fns.keys()], ["ShipmentReservHandlUnitSet"]);
});

test("IFS Cloud rows: projection, member, Read/Create/Update/Delete and counts per flow", () => {
  const src = '/*\n#importSource("/main/ifsapplications/projection/v1/CustomerOrderHandling.svc")\n*/\nlet CustomerOrderSet = 1;\nfunction CustomerOrderSet_Create() { PostResponse(x) }\nfunction CustomerOrderSet_Patch() { PatchResponse(x) }\nfunction CustomerOrderSet_Delete() { DeleteResponse(x) }';
  const d = { data: [{ type: "module-added", name: "Co" }, step("s", "start", "Start"),
    step("x", "script", "Do", { type: "script-step-configuration", connector: { name: "R", type: "Http.Rest" }, script: "Co.CustomerOrderSet; Co.CustomerOrderSet; Co.CustomerOrderSet_Create(); Co.CustomerOrderSet_Patch()" }), arrow("a", "s", "x")] };
  const root = { name: "root", type: "root", children: [{ name: "App", type: "application", id: "a", def: d, children: [{ name: "Co", type: "module", source: src, children: [] }] }] };
  const res = A.analyzeTree(root, {});
  const rows = A.apiFunctionRows(res.unique, res.nodes);
  const byFn = Object.fromEntries(rows.map((r) => [r[5], [r[3], r[6]]]));
  assert.deepEqual(byFn, { CustomerOrderSet: ["Read", 2], CustomerOrderSet_Create: ["Create", 1], CustomerOrderSet_Patch: ["Update", 1] });
  assert.match(A.usageCounts(rows), /1 projections \(1 read, 1 create, 1 update\)/);
});

test("a module function without an HTTP call counts as Custom", () => {
  const src = '/*\n#importSource("/main/ifsapplications/projection/v1/P.svc")\n*/\nlet ASet = 1;\nfunction Helper() { return 1 }\nfunction Fetch() { GetResponse(x) }';
  const d = { data: [{ type: "module-added", name: "M" }, step("s", "start", "Start"),
    step("x", "script", "Do", { type: "script-step-configuration", connector: { name: "R", type: "Http.Rest" }, script: "M.ASet; M.Helper(); M.Fetch()" }), arrow("a", "s", "x")] };
  const root = { name: "root", type: "root", children: [{ name: "App", type: "application", id: "a", def: d, children: [{ name: "M", type: "module", source: src, children: [] }] }] };
  const res = A.analyzeTree(root, {});
  const kinds = Object.fromEntries(A.apiFunctionRows(res.unique, res.nodes).map((r) => [r[5], r[3]]));
  assert.deepEqual(kinds, { ASet: "Read", Helper: "Custom", Fetch: "Read" });
});

test("module calls in steps not connected to the main flow are listed last and marked", () => {
  const src = '/*\n#importSource("/main/ifsapplications/projection/v1/P.svc")\n*/\nlet ASet = 1;\nlet BSet = 1;';
  const d = { data: [{ type: "module-added", name: "M" }, step("s", "start", "Start"),
    step("x", "script", "Live", { type: "script-step-configuration", connector: { name: "R", type: "Http.Rest" }, script: "M.ASet" }),
    step("y", "script", "Loose", { type: "script-step-configuration", connector: { name: "R", type: "Http.Rest" }, script: "M.BSet; M.ASet" }), arrow("a", "s", "x")] };
  const root = { name: "root", type: "root", children: [{ name: "App", type: "application", id: "a", def: d, children: [{ name: "M", type: "module", source: src, children: [] }] }] };
  const res = A.analyzeTree(root, {});
  const rows = A.apiFunctionRows(res.unique, res.nodes).map((r) => [r[5], r[6], !!r[7]]);
  assert.deepEqual(rows, [["ASet", 1, false], ["ASet", 1, true], ["BSet", 1, true]]);
});

test("entities (…/entity/… services) are listed and tagged in the IFS Cloud rows", () => {
  const mk = (kind) => `/*\n#importSource("/main/ifsapplications/${kind}/v1/Thing.svc")\n*/\nlet ThingSet = 1;`;
  const run = (kind) => {
    const d = { data: [{ type: "module-added", name: "M" }, step("s", "start", "Start"),
      step("x", "script", "Do", { type: "script-step-configuration", connector: { name: "R", type: "Http.Rest" }, script: "M.ThingSet" }), arrow("a", "s", "x")] };
    const root = { name: "root", type: "root", children: [{ name: "App", type: "application", id: "a", def: d, children: [{ name: "M", type: "module", source: mk(kind), children: [] }] }] };
    const res = A.analyzeTree(root, {});
    return { rows: A.apiFunctionRows(res.unique, res.nodes), list: A.entityList(A.aggregate(res.unique, res.nodes)) };
  };
  const ent = run("entity"), proj = run("projection");
  assert.deepEqual(ent.list.map((e) => e.name), ["Thing"]);
  assert.equal(ent.rows[0][8], true);
  assert.deepEqual(proj.list, []);
  assert.equal(proj.rows[0][8], false);
});

test("a package scan includes automations (with the component they run) and assets no app uses", async () => {
  const calls = [];
  const def = (name, type) => ({ name, itemType: type, headVersionId: `${name}-v1`, data: [] });
  globalThis.NovacuraHub = {
    getPackages: async () => [{ id: "pk", name: "Pkg" }],
    getProducts: async () => [
      { id: "app-p", name: "App", type: "application", mainBranch: { versionInfo: { assets: [{ assetId: "comp-used" }] } } }, // the assets it uses, not itself
      { id: "auto-p", name: "Auto", type: "automation", assetDto: { assetId: "auto-item" } }
    ],
    getPackageAssets: async () => [{ id: "comp-used", name: "Used", type: "component" }, { id: "comp-loose", name: "Loose", type: "component" }, { id: "mod-loose", name: "LooseMod", type: "module", mainBranch: { headVersionId: "m1" } }],
    getItemDefinition: async (_o, id) => { calls.push(`def:${id}`); if (id === "auto-p") throw Object.assign(new Error("422"), { status: 422 }); return id === "auto-item" ? def("Runner", "component") : def(id === "app-p" ? "App" : id, id.startsWith("comp") ? "component" : "application"); },
    getProductConsistsOf: async (_o, _p, productId) => { calls.push(`deps:${productId}`); return productId === "app-p" ? [{ id: "comp-used", name: "Used", type: "component", headVersionId: "c1", consistsOf: [] }] : [{ id: "auto-item", name: "Runner", type: "component", headVersionId: "r1", consistsOf: [] }]; }, // an automation consists of the component it runs
    getAssetConsistsOf: async () => [],
    getModuleXml: async () => "<Module><Source>x</Source></Module>",
    moduleSourceFromXml: () => "x"
  };
  delete require.cache[require.resolve("./tree.js")];
  require("./tree.js");
  const tree = await globalThis.NovacuraTree.createLoader("org").packageTree("pk", "Pkg");
  const byName = Object.fromEntries(tree.children.map((c) => [c.name, c]));
  assert.deepEqual(Object.keys(byName).sort(), ["App", "Auto", "Loose", "LooseMod"]);
  assert.equal(byName.Auto.type, "automation");
  assert.ok(calls.includes("def:auto-item") && !calls.includes("def:auto-p"), "an automation has no designer item: the component it runs is read");
  assert.deepEqual(byName.Auto.children.map((c) => `${c.type}:${c.name}`), ["component:Runner"]);
  assert.ok(calls.includes("deps:auto-p"), "its dependencies by its product id");
  assert.ok(calls.includes("def:app-p") && calls.includes("deps:app-p"), "an application is read by its own id, not by an asset it uses");
  assert.equal(byName.App.children.length, 1);
  assert.equal(byName.Loose.unused, true);
});

test("modules and components a flow lists but no step uses are marked not used", () => {
  const d = { data: [step("s", "start", "Start"),
    step("x", "script", "Do", { type: "script-step-configuration", connector: { name: "R", type: "Http.Rest" }, script: "UsedMod.Run(); " }),
    step("c", "component", "Comp", { type: "component-step-configuration", componentId: "comp-used" }), arrow("a", "s", "x"), arrow("b", "x", "c")] };
  const kid = (name, type, id) => ({ name, type, id, source: type === "module" ? "x" : null, def: type === "component" ? { data: [] } : null, children: [] });
  const root = { name: "root", type: "root", children: [{ name: "App", type: "application", id: "a", def: d, children: [kid("UsedMod", "module", "m1"), kid("DeadMod", "module", "m2"), kid("Used", "component", "comp-used"), kid("Dead", "component", "comp-dead")] }] };
  A.analyzeTree(root, {});
  const by = Object.fromEntries(root.children[0].children.map((c) => [c.name, !!c.unused]));
  assert.deepEqual(by, { UsedMod: false, DeadMod: true, Used: false, Dead: true });
});

test("module calls of loose steps added since the last commit are listed greyed out too", () => {
  const src = '/*\n#importSource("/main/ifsapplications/projection/v1/P.svc")\n*/\nlet ASet = 1;';
  const d = { data: [{ type: "module-added", name: "M" }, step("s", "start", "Start"),
    step("y", "script", "getDocText", { type: "script-step-configuration", connector: { name: "R", type: "Http.Rest" }, script: "M.ASet" })] };
  const root = { name: "root", type: "root", children: [{ name: "App", type: "application", id: "a", def: d, uncommitted: ["y"], children: [{ name: "M", type: "module", source: src, children: [] }] }] };
  const res = A.analyzeTree(root, {});
  const rows = A.apiFunctionRows(res.unique, res.nodes).map((r) => [r[5], r[6], !!r[7]]);
  assert.deepEqual(rows, [["ASet", 1, true]]);
});

test("data arrow steps are no dead ends; modules with HTTP calls need a REST connector (IFS = error, others = warning)", () => {
  const ifsSrc = '/*\n#importSource("/main/ifsapplications/projection/v1/P.svc")\n*/\nfunction GetX() { let r = GetResponse(); }';
  const otherSrc = 'function Ping() { let r = GetResponse(); }\nfunction Calc() { 1 }';
  const sc = (id, script, con) => step(id, "script", id, { type: "script-step-configuration", connector: con, script });
  const d = { data: [{ type: "module-added", name: "Ifs" }, { type: "module-added", name: "Oth" }, step("s", "start", "Start"),
    sc("a", "Ifs.GetX()", { name: "L", type: "Local" }), sc("b", "Oth.Ping()", { name: "L", type: "Local" }), sc("c", "Oth.Calc()", { name: "L", type: "Local" }),
    sc("d", "Ifs.GetX()", { name: "R", type: "Http.Rest" }), sc("e", "1", { name: "L", type: "Local" }), step("z", "end", "End"),
    arrow("1", "s", "a"), arrow("2", "a", "b"), arrow("3", "b", "c"), arrow("4", "c", "d"), arrow("5", "d", "z"),
    { type: "arrow-created", id: "6", fromStep: "e", toStep: "d", arrowKind: "data" }, arrow("7", "s", "e")] };
  const kid = (name, source) => ({ name, type: "module", source, children: [] });
  const root = { name: "root", type: "root", children: [{ name: "App", type: "application", id: "a", def: d, children: [kid("Ifs", ifsSrc), kid("Oth", otherSrc)] }] };
  const res = A.analyzeTree(root, {});
  const issues = res.unique.find(([n]) => n.name === "App")[1].issues.map((i) => [i.sev, i.step, i.msg.replace(/\(.*?\)/, "")]);
  assert.ok(issues.some((i) => i[0] === "error" && i[1] === "a" && /IFS module Ifs/.test(i[2])));
  assert.ok(issues.some((i) => i[0] === "warning" && i[1] === "b" && /module Oth/.test(i[2])));
  assert.ok(!issues.some((i) => i[1] === "c" || i[1] === "d"), "custom functions and REST connectors are fine");
});
