import test from "node:test";
import assert from "node:assert/strict";
import { resolveMissingVersions } from "./migration/classicVersionSubstitution.js";
import { buildIncludeDependencyOrder } from "./migration/classicArchive.js";

// Minimal decoded flows: collectAllItems/decodeIncludedWorkflow read item.tagNode XML nodes, so
// build tiny xmlLite-shaped nodes through the real decoder helpers.
import { parseXml } from "./migration/xmlLite.js";
function ref(version, schema, label) {
  const xml = `<Tag><VersionIdentifier>${version}</VersionIdentifier><OutputRecord>R</OutputRecord><StartParameters><Schema>${schema}</Schema></StartParameters></Tag>`;
  return { stepType: "IncludedWorkflowItem", label, tagNode: parseXml(xml).root ?? parseXml(xml) };
}
const flow = (name, id, schema, items = []) => ({ name, versionIdentifier: id, header: { startParametersSchema: schema }, items, arrows: [], annotations: [] });

test("a missing version resolves to the flow with the same start parameters, by name first", () => {
  const addr = flow("AEB Address Screening", "A", "AddressTbl*(X, Y)");
  const other = flow("Other", "O", "AddressTbl*(X, Y)");
  const user = flow("Caller", "C", "", [ref("MISSING", "AddressTbl*(X, Y)", "Address Screening")]);
  const { aliases, substitutions } = resolveMissingVersions([other, addr, user]);
  assert.equal(aliases.get("MISSING"), "A");
  assert.equal(substitutions.length, 1);
  assert.equal(substitutions[0].ambiguous, false);
});

test("no matching start parameters leaves the reference unresolved", () => {
  const user = flow("Caller", "C", "", [ref("MISSING", "Z*(Q)", "AEB Check")]);
  assert.equal(resolveMissingVersions([user, flow("A", "A", "X")]).aliases.size, 0);
});

test("dependency order treats a substituted reference as a dependency", () => {
  const a = flow("A", "A", "S*(x)");
  const c = flow("C", "C", "", [ref("MISSING", "S*(x)", "a")]);
  const { aliases } = resolveMissingVersions([c, a]);
  const { order, unresolvedReferences } = buildIncludeDependencyOrder([c, a], aliases);
  assert.deepEqual(order.map((f) => f.versionIdentifier), ["A", "C"]);
  assert.equal(unresolvedReferences.length, 0);
});
