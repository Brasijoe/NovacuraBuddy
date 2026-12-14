const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { addBatchCall, serviceName, hasBatchCall } = require("./module-batch.js");
const { splitChunks } = require("./module-merge.js");

const fixture = fs.readFileSync(path.join(__dirname, "fixtures", "codegen-shop-repair-picking-locat.flowscript"), "utf8");

test("serviceName reads the .svc of the import header", () => {
  assert.equal(serviceName(fixture), "CustomProjectionShopRepairPickingLocat");
  assert.equal(serviceName("let a = 1;"), null);
});

test("addBatchCall appends BatchCall bound to the module's service", () => {
  const out = addBatchCall(fixture);
  assert.ok(out.startsWith(fixture.trimEnd()));
  assert.match(out, /function BatchCall\(requests: BatchRequest\*, atomic: boolean = false, headers: Header\* = \[\]\): BatchResponse\*/);
  assert.match(out, /`\/CustomProjectionShopRepairPickingLocat\.svc\/\$batch`/);
  const names = splitChunks(out).chunks.map((c) => c.name).filter(Boolean);
  for (const n of ["BatchRequest", "BatchResponse", "batchHttpPart", "batchChangeset", "batchBodyOf", "BatchCall"]) assert.ok(names.includes(n), n);
});

test("addBatchCall is idempotent and skips modules without a service", () => {
  const once = addBatchCall(fixture);
  assert.equal(addBatchCall(once), once);
  assert.ok(hasBatchCall(once));
  assert.equal(addBatchCall("let a = 1;"), "let a = 1;");
});
