const test = require("node:test");
const assert = require("node:assert");
const S = require("./flow-proxy-setup.js");
const { SOURCE } = require("./flow-proxy-module.js");

test("the bundled module source is the allowlist module", () => {
  assert.match(SOURCE, /function Run\(op: text, argsJson: text, page: text\?\): text/);
  assert.match(SOURCE, /perm\.metadata/);
  assert.doesNotMatch(SOURCE, /DRAFT/);
});

test("the flow design: start params, one script step on the connector, module added, matching result type", () => {
  let n = 0;
  const d = S.componentDesign({ moduleId: "M", moduleVersionId: "MV", connector: { id: "C", name: "IFS Cloud X" }, newId: () => `id${++n}` });
  const script = d.data.find((e) => e.stepType === "script");
  assert.equal(script.configuration.script, "return NbIfsProxy.Run(op, args, null);");
  assert.deepEqual(script.configuration.connector, { id: "C", name: "IFS Cloud X", type: "Http.Rest" });
  assert.equal(d.data.find((e) => e.stepType === "start").configuration.startConfiguration.expression, "{ op: text, args: text }");
  assert.deepEqual(d.data.find((e) => e.type === "module-added"), { type: "module-added", name: "NbIfsProxy", moduleId: "M" });
  assert.equal(d.assets[0].assetVersion, "MV");
  assert.equal(d.resultTypeExpression, "{ Response: text }");
  assert.equal(d.data.filter((e) => e.type === "arrow-created").length, 2);
});

test("createAutomation sends the captured body shape and reads the committed flow version", async () => {
  const calls = [];
  const flowFetch = async (path, init) => {
    calls.push({ path, init });
    if (path.endsWith("/assets/F")) return { ok: true, json: async () => ({ mainBranch: { latestCommitted: { id: "FV" } } }) };
    if (path.endsWith("/automations")) return { ok: true, json: async () => ({ id: "A1" }) };
    return { ok: true, json: async () => ({}) };
  };
  const design = S.componentDesign({ moduleId: "M", moduleVersionId: "MV", connector: { id: "C", name: "x" } });
  const r = await S.createAutomation({ flowFetch, orgId: "O", packageId: "P", component: { itemId: "F", design }, module: { assetId: "M", committedVersionId: "MV" } });
  assert.deepEqual(r, { automationId: "A1", flowVersionId: "FV" });
  const body = JSON.parse(calls[1].init.body);
  assert.equal(body.type, "automation");
  assert.equal(body.assetDto.assetVersionId, "FV");
  assert.equal(body.assetDto.assets[0].assetVersionId, "MV");
  assert.match(calls[2].path, /versions\/batch$/);
  assert.deepEqual(JSON.parse(calls[2].init.body), [{ itemId: "F", versionId: "FV" }]);
});

test("webhookUrl returns the address only when the webhook is on", async () => {
  const mk = (s) => async () => ({ ok: true, json: async () => s });
  const args = { orgId: "O", packageId: "P", automationId: "A", envId: "E" };
  assert.equal(await S.webhookUrl({ ...args, flowFetch: mk({ E: { webHook: { url: "https://run.novacura.com/E/abcd1234", isEnabled: true } } }) }), "https://run.novacura.com/E/abcd1234");
  assert.equal(await S.webhookUrl({ ...args, flowFetch: mk({ E: { webHook: { url: "u", isEnabled: false } } }) }), null);
});
