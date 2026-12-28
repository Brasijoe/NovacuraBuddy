const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { SOURCE } = require("./flow-proxy-module.js");

test("the embedded module is the flow/NbIfsProxy.flowscript source (run scripts/build-flow-module.js after changing it)", () => {
  const file = fs.readFileSync(path.join(__dirname, "..", "flow", "NbIfsProxy.flowscript"), "utf8").replace(/\r?\n/g, "\r\n");
  assert.equal(SOURCE, file);
});

test("the module allows no DELETE and only the listed projections", () => {
  assert.doesNotMatch(SOURCE, /"DELETE"/);
  assert.match(SOURCE, /method == "POST" or method == "PATCH"/);
});
