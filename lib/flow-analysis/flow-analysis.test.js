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
