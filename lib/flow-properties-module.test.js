const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const M = require("./flow-properties-module.js");

// Flow's code generator output for CustomProjectionShopRepairPickingLocat (user capture 2026-10-20,
// a few write functions left out).
const GENERATED = fs.readFileSync(path.join(__dirname, "fixtures", "codegen-shop-repair-picking-locat.flowscript"), "utf8");
const names = (code) => M.splitDeclarations(code).map((c) => c.name).filter(Boolean);

test("extractSet keeps the shared prelude, the Set, its by-key read and create/delete with their types", () => {
  const { prelude, code } = M.extractSet(GENERATED, "ShopRepairPickingLocatSet");
  assert.deepEqual(names(code), [
    "ShopRepairPickingLocat", "ShopRepairPickingLocat_Keys", "keyFilterForShopRepairPickingLocat", "getShopRepairPickingLocatSetRows", "ShopRepairPickingLocatSet",
    "GetShopRepairPickingLocatSetByKey", "ShopRepairPickingLocatInsertRequest", "ShopRepairPickingLocatSet_Create", "ShopRepairPickingLocatSet_Delete"
  ]);
  assert.match(code, /Cf_Locationno: text\? = null,/);
  assert.match(code, /^let ShopRepairPickingLocatSet = Queryable\.Create<ODataQueryTranslation, ShopRepairPickingLocat, text>/m);
  assert.match(code, /function ShopRepairPickingLocatSet_Create\(/);
  assert.match(code, /function ShopRepairPickingLocatSet_Delete\(Objkey:text, ifMatch: text = "\*"/);
  assert.doesNotMatch(code, /Reference_|ConfigEntityDec|CopyValues/);

  assert.match(prelude, /^let basePath = 'b2b\/ifsapplications\/projection\/v1';\n\nopen Seq;/);
  for (const shared of ["ODataQueryTranslation", "IFSError", "Header", "getTranslation", "buildQueryString", "renamerFunction", "GetResponse", "HandleHTTPResponse", "GetTypeMismatchErrorMessage"]) {
    assert.ok(names(prelude).includes(shared), shared);
  }
  assert.doesNotMatch(prelude, /#importSource|ShopRepairPickingLocat/);
});

test("extractSet also keeps update/patch functions of the Set with their request types", () => {
  const patch = `${GENERATED}
type ShopRepairPickingLocatUpdateRequest = {
    optional Cf_Site: text,
};
/** Update entity in ShopRepairPickingLocatSet */
function ShopRepairPickingLocatSet_Update(Objkey:text, input: ShopRepairPickingLocatUpdateRequest, ifMatch: text = "*", headers: Header* = []) {
    return PatchResponse(\`/x(Objkey='{str(Objkey)}')\`, JSON.serialize(input), MergeHeaders([{ Name: 'If-Match', Value: ifMatch }], headers))
}
function ShopRepairPickingLocatSetOther_Create() => 1
`;
  const { code } = M.extractSet(patch, "ShopRepairPickingLocatSet");
  assert.ok(names(code).includes("ShopRepairPickingLocatSet_Update"));
  assert.ok(names(code).includes("ShopRepairPickingLocatUpdateRequest"));
  assert.ok(!names(code).includes("ShopRepairPickingLocatSetOther_Create"));
});

test("comment lines stay with the declaration below them", () => {
  const chunks = M.splitDeclarations("type A = {}\n\n// about b\nfunction b() => 1\n/** doc */\nlet c = 2");
  assert.deepEqual(chunks.map((c) => [c.name, c.text]), [["A", "type A = {}"], ["b", "// about b\nfunction b() => 1"], ["c", "/** doc */\nlet c = 2"]]);
});

test("extractSet fails plainly when the generator output looks different", () => {
  assert.throws(() => M.extractSet("let x = 1", "XSet"), /no GetTypeMismatchErrorMessage/);
  assert.throws(() => M.extractSet(GENERATED, "OtherSet"), /^Error: The generated module has no OtherSet\.$/);
});

const block = (lu, extra = "") => ({ lu, code: `${extra}type ${lu}Row = { Objkey: text }\n\nlet ${lu}Set = 1` });

test("mergeModule builds a new module with one marked block per LU", () => {
  const { source, included, conflicts, lus } = M.mergeModule({ existingSource: null, prelude: "let basePath = 'x';", blocks: [block("A"), block("B")], stamp: "2026-10-20 22:00" });
  assert.deepEqual([included, conflicts, lus], [["A", "B"], [], ["A", "B"]]);
  assert.ok(M.isOurs(source));
  assert.match(source, /\*\/\nlet basePath = 'x';\n\n\/\/ >>> FlowProperties: A\ntype ARow/);
  assert.deepEqual(M.parseBlocks(source).map((b) => b.lu), ["A", "B"]);
});

test("mergeModule keeps earlier LUs, replaces re-imported ones in place, appends new ones", () => {
  const first = M.mergeModule({ existingSource: null, prelude: "let basePath = 'old';", blocks: [block("A"), block("B")], stamp: "1" }).source;
  const changedB = { lu: "B", code: "let BSet = 2" };
  const { source, lus } = M.mergeModule({ existingSource: first.replace(/\n/g, "\r\n"), prelude: "let basePath = 'new';", blocks: [changedB, block("C")], stamp: "2" });
  assert.deepEqual(lus, ["A", "B", "C"]);
  assert.equal(M.parseBlocks(source).find((b) => b.lu === "B").code, "let BSet = 2");
  assert.match(source, /basePath = 'new'/);
  assert.doesNotMatch(source, /basePath = 'old'/);
});

test("a declaration shared with another LU is kept once; a different one with the same name rejects that LU", () => {
  const shared = "type Common = { a: text }\n\n";
  const first = M.mergeModule({ existingSource: null, prelude: "", blocks: [block("A", shared)], stamp: "1" }).source;
  const same = M.mergeModule({ existingSource: first, prelude: "", blocks: [block("B", shared)], stamp: "2" });
  assert.deepEqual(same.included, ["B"]);
  assert.equal(same.source.match(/type Common/g).length, 1);

  const other = M.mergeModule({ existingSource: first, prelude: "", blocks: [block("C", "type Common = { b: number }\n\n")], stamp: "3" });
  assert.deepEqual(other.included, []);
  assert.deepEqual(other.conflicts, [{ lu: "C", message: "Common is already declared differently by another LU in FlowProperties." }]);
});

test("a FlowProperties module someone else wrote is never overwritten", () => {
  assert.throws(() => M.mergeModule({ existingSource: "let mine = 1", prelude: "", blocks: [block("A")], stamp: "1" }),
    /^Error: A FlowProperties module exists but was not made by NovacuraBuddy/);
});

test("updateFlowPropertiesModule commits once with the LUs that generated; failures are reported", async () => {
  const commits = [];
  const result = await M.updateFlowPropertiesModule({
    luNames: ["ShopRepairPickingLocation", "Broken"],
    generate: async (lu) => {
      if (lu === "Broken") throw new Error("No Main, Integration, or ExternalB2B service URL found for projection 'CustomProjectionBroken'.");
      return { code: GENERATED, setName: "ShopRepairPickingLocatSet" };
    },
    readExisting: async () => null,
    commit: async (source, asset) => { commits.push({ source, asset }); return { id: "m1" }; },
    now: () => "2026-10-20 22:00"
  });
  assert.deepEqual(result.included, ["ShopRepairPickingLocation"]);
  assert.deepEqual(result.failed.map((f) => f.lu), ["Broken"]);
  assert.equal(commits.length, 1);
  assert.equal(commits[0].asset, null);
  assert.deepEqual(M.parseBlocks(commits[0].source).map((b) => b.lu), ["ShopRepairPickingLocation"]);
});

test("updateFlowPropertiesModule commits nothing when no LU could be generated", async () => {
  let committed = false;
  const result = await M.updateFlowPropertiesModule({
    luNames: ["A"], generate: async () => { throw new Error("nope"); },
    readExisting: async () => { throw new Error("must not be read"); }, commit: async () => { committed = true; }, now: () => ""
  });
  assert.deepEqual(result, { included: [], failed: [{ lu: "A", message: "nope" }], lus: [] });
  assert.equal(committed, false);
});

test("assertOurs accepts empty or NovacuraBuddy modules and refuses foreign ones", () => {
  assert.doesNotThrow(() => M.assertOurs(""));
  assert.doesNotThrow(() => M.assertOurs(null));
  assert.doesNotThrow(() => M.assertOurs(M.mergeModule({ existingSource: null, prelude: "", blocks: [block("A")], stamp: "1" }).source));
  assert.throws(() => M.assertOurs("let mine = 1"), /not made by NovacuraBuddy/);
});

test("mergeModule with allowForeign appends LU blocks to a hand-made module and keeps its code", () => {
  const prelude = "function GetTypeMismatchErrorMessage() {}";
  const first = M.mergeModule({ existingSource: "// mine\nfunction Hello() {}\n", prelude, blocks: [{ lu: "NcA", code: "function ASet() {}\nfunction ASet_Create() {}" }], stamp: "t1", allowForeign: true });
  assert.ok(first.source.startsWith("// mine\nfunction Hello() {}"));
  assert.deepEqual(first.included, ["NcA"]);
  assert.match(first.source, />>> FlowProperties: NcA/);
  const second = M.mergeModule({ existingSource: first.source, prelude, blocks: [{ lu: "NcA", code: "function ASet() {}\nfunction ASet_Create() { 1 }" }, { lu: "NcB", code: "function BSet() {}" }], stamp: "t2", allowForeign: true });
  assert.deepEqual(second.included, ["NcA", "NcB"]);
  assert.equal(second.source.split("// >>> FlowProperties: NcA").length, 2, "the NcA block is replaced, not duplicated");
  assert.equal(second.source.split("function GetTypeMismatchErrorMessage").length, 2, "shared helpers are not repeated");
  assert.match(second.source, /function Hello\(\) \{\}/);
});

test("allowForeign rejects an LU whose declaration clashes with different code in the module", () => {
  const r = M.mergeModule({ existingSource: "function ASet() { mine }\n", prelude: "function GetTypeMismatchErrorMessage() {}", blocks: [{ lu: "NcA", code: "function ASet() {}" }], stamp: "t", allowForeign: true });
  assert.deepEqual(r.included, []);
  assert.match(r.conflicts[0].message, /ASet is already declared differently/);
});

test("without allowForeign a hand-made module is still refused", () => {
  assert.throws(() => M.mergeModule({ existingSource: "function Hello() {}", prelude: "", blocks: [], stamp: "t" }), /not made by NovacuraBuddy/);
});

test("recoverFromCommitted restores LU blocks that an empty or stale head lost", () => {
  const prelude = "function GetTypeMismatchErrorMessage() {}";
  const committed = M.mergeModule({ existingSource: null, prelude, blocks: [block("NcA"), block("NcB")], stamp: "1" }).source;
  const staleHead = M.mergeModule({ existingSource: null, prelude, blocks: [block("OldC")], stamp: "2" }).source;
  assert.deepEqual(M.recoverFromCommitted("", committed).recovered, ["NcA", "NcB"]);
  const r = M.recoverFromCommitted(staleHead, committed);
  assert.deepEqual(r.recovered, ["NcA", "NcB"]);
  assert.deepEqual(M.parseBlocks(r.source).map((b) => b.lu).sort(), ["NcA", "NcB", "OldC"]);
  assert.deepEqual(M.recoverFromCommitted(committed, committed).recovered, []);
  assert.deepEqual(M.recoverFromCommitted("let mine = 1", committed).recovered, [], "a hand-made head is left alone");
  assert.deepEqual(M.recoverFromCommitted(committed, null).recovered, []);
});

test("updateFlowPropertiesModule merges into the recovered source and reports what it restored", async () => {
  const prelude = "function GetTypeMismatchErrorMessage() {}";
  const committedSource = M.mergeModule({ existingSource: null, prelude, blocks: [block("NcA")], stamp: "1" }).source;
  let written = null;
  const result = await M.updateFlowPropertiesModule({
    luNames: ["NcB"], now: () => "t",
    generate: async () => ({ code: `${prelude}\nfunction BSet() {}\nfunction BSet_Update() {}`, setName: "BSet" }),
    readExisting: async () => ({ asset: { id: 1 }, source: "" }),
    readCommitted: async () => committedSource,
    commit: async (source) => { written = source; }
  });
  assert.deepEqual(result.recovered, ["NcA"]);
  assert.match(written, />>> FlowProperties: NcA/);
  assert.match(written, /BSet_Update/);
});

test("luDefinitionsFromModule turns the blocks into LU definitions, one per prefixed name, writes preferred", () => {
  const row = (name, fields) => `type ${name} = {\n  "@odata.etag": text,\n  luname: text = null,\n  Objkey: text,\n${fields.map((f) => `  ${f}: text = null,`).join("\n")}\n}`;
  const old = { lu: "CNcExpenseDomains", code: `${row("CNcExpenseDomains", ["Cf_Domain"])}\n\nlet CNcExpenseDomainsSet = 1` };
  const fresh = { lu: "NcExpenseDomains", code: `${row("NcExpenseDomains", ["Cf_Domain"])}\n\nlet NcExpenseDomainsSet = 1\n\nfunction NcExpenseDomainsSet_Update(Objkey:text) {}` };
  const user = { lu: "NcUserProperties", code: row("NcUserProperties", ["Cf_User_Id", "Cf_Starttime"]) };
  const plain = { lu: "DeviceList", code: row("DeviceList", ["Cf_Deviceid"]) };
  const source = M.mergeModule({ existingSource: null, prelude: "", blocks: [old, fresh, user, plain], stamp: "t" }).source;
  const lus = M.luDefinitionsFromModule(source, { prefix: "Nc" });
  assert.deepEqual(lus.map((l) => l.name).sort(), ["DeviceList", "ExpenseDomains", "UserProperties"]);
  const exp = lus.find((l) => l.name === "ExpenseDomains");
  assert.equal(exp.writes, true);
  assert.deepEqual(exp.attributes.map((a) => a.name), ["DOMAIN"]);
  assert.deepEqual(lus.find((l) => l.name === "UserProperties").attributes.map((a) => a.name), ["USER_ID", "STARTTIME"]);
  const cOnly = M.luDefinitionsFromModule(M.mergeModule({ existingSource: null, prelude: "", blocks: [old], stamp: "t" }).source, { prefix: "Nc" });
  assert.equal(cOnly[0].name, "ExpenseDomains", "the prefix and IFS' leading C are dropped");
});

test("updateFlowPropertiesModule regenerates read-only blocks from an older build so they get update functions", async () => {
  const prelude = "function GetTypeMismatchErrorMessage() {}";
  const existing = M.mergeModule({ existingSource: null, prelude, blocks: [{ lu: "CNcOld", code: "type CNcOld = { Objkey: text }\n\nlet CNcOldSet = 1" }], stamp: "1" }).source;
  let written = null;
  const result = await M.updateFlowPropertiesModule({
    luNames: ["NcNew"], now: () => "t",
    generate: async (lu) => ({ code: `${prelude}\ntype ${lu} = { Objkey: text }\nlet ${lu}Set = 1\nfunction ${lu}Set_Update(Objkey:text) {}`, setName: `${lu}Set` }),
    readExisting: async () => ({ asset: { id: 1 }, source: existing }),
    commit: async (source) => { written = source; }
  });
  assert.deepEqual(result.refreshed, ["CNcOld"]);
  assert.deepEqual(result.included, ["NcNew"]);
  assert.match(written, /function CNcOldSet_Update/);
});

test("luDefinitionsFromModule keeps the attributes of every block of the same LU", () => {
  const row = (name, fields) => `type ${name} = {\n  Objkey: text,\n${fields.map((f) => `  ${f}: text? = null,`).join("\n")}\n}`;
  const nc = { lu: "NcUserProperties", code: `${row("NcUserProperties", ["Cf_Pickingtype", "Cf_Starttime"])}\n\nfunction NcUserPropertiesSet_Update(Objkey:text) {}` };
  const old = { lu: "UserProperties", code: row("UserProperties", ["Cf_Pickingtype", "Cf_Homeofficeshowallemp"]) };
  const source = M.mergeModule({ existingSource: null, prelude: "", blocks: [nc, old], stamp: "t" }).source;
  const [lu] = M.luDefinitionsFromModule(source, { prefix: "Nc" });
  assert.equal(lu.name, "UserProperties");
  assert.deepEqual(lu.attributes.map((a) => a.name), ["PICKINGTYPE", "STARTTIME", "HOMEOFFICESHOWALLEMP"]);
});
