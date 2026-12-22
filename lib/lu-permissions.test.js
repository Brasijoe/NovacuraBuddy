const test = require("node:test");
const assert = require("node:assert/strict");
const LuPermissions = require("./lu-permissions.js");

test("always needs EntityConfigHandling write, PermissionSetHandling and ProjectionExplorer read", () => {
  const rows = LuPermissions.requiredProjections({ lus: [{ name: "NcFoo", attributes: [] }] });
  assert.deepEqual(rows.map((r) => [r.projection, r.access]), [["EntityConfigHandling", "write"], ["PermissionSetHandling", "read"], ["ProjectionExplorer", "read"], ["DEFINE SQL", "write"]]);
});

test("grants make PermissionSetHandling a write", () => {
  const rows = LuPermissions.requiredProjections({ lus: [], permissionSetIds: ["MY_SET"] });
  assert.equal(rows.find((r) => r.projection === "PermissionSetHandling").access, "write");
});

test("LU projection only with row data (write) or a module (read)", () => {
  const withRows = LuPermissions.requiredProjections({ lus: [{ name: "NcFoo", rows: [{}, {}] }] });
  const own = withRows.find((r) => r.projection === "CustomProjectionNcFoo");
  assert.equal(own.access, "write");
  assert.equal(own.createdByDeploy, true);
  const mod = LuPermissions.requiredProjections({ lus: [{ name: "NcFoo" }], withModule: true });
  assert.equal(mod.find((r) => r.projection === "CustomProjectionNcFoo").access, "read");
});

test("projection name keeps 22 characters of the LU name", () => {
  const rows = LuPermissions.requiredProjections({ lus: [{ name: "NcAVeryLongLuNameThatIsCut" }], withModule: true });
  assert.ok(rows.some((r) => r.projection === "CustomProjectionNcAVeryLongLuNameThatI"));
});

test("user candidates from token claims, matched case-insensitively", () => {
  const payload = Buffer.from(JSON.stringify({ preferred_username: "service-account-nc_buddy", azp: "NC_BUDDY" })).toString("base64url");
  const claims = LuPermissions.tokenClaims(`x.${payload}.y`);
  const cands = LuPermissions.userCandidates(claims, "NC_BUDDY");
  assert.ok(cands.includes("nc_buddy"));
  assert.equal(LuPermissions.matchUser(cands, [{ id: "ALICE" }, { id: "NC_BUDDY" }]), "NC_BUDDY");
  assert.equal(LuPermissions.matchUser(cands, [{ id: "ALICE" }]), null);
  assert.deepEqual(LuPermissions.tokenClaims("garbage"), {});
});

test("the generator's own service projections are marked known (not looked up in ProjectionExplorer)", () => {
  const rows = LuPermissions.requiredProjections({ lus: [{ name: "NcFoo", rows: [{}] }] });
  assert.ok(rows.filter((r) => !r.createdByDeploy && !r.system).every((r) => r.known));
  assert.ok(!rows.find((r) => r.createdByDeploy).known);
});

test("DEFINE SQL is required as a system privilege row", () => {
  const row = LuPermissions.requiredProjections({ lus: [] }).find((r) => r.projection === "DEFINE SQL");
  assert.equal(row.system, true);
});
