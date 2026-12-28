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
    if (path.endsWith("/automations")) return { ok: true, json: async () => ({ id: "A1", mainBranch: { id: "B", headVersionId: "H" } }) };
    return { ok: true, json: async () => ({}) };
  };
  const design = S.componentDesign({ moduleId: "M", moduleVersionId: "MV", connector: { id: "C", name: "x" } });
  const r = await S.createAutomation({ flowFetch, orgId: "O", packageId: "P", component: { itemId: "F", design }, module: { assetId: "M", committedVersionId: "MV" } });
  assert.deepEqual(r, { automationId: "A1", flowVersionId: "FV", branchId: "B", headVersionId: "H" });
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

test("deployAutomation runs the captured commit and deploy order; enableWebhook patches the settings", async () => {
  const calls = [];
  const flowFetch = async (path, init = {}) => { calls.push((init.method || "GET") + " " + path); return { ok: true, status: 200, json: async () => ({ snapshot: "T", errors: [] }) }; };
  const design = S.componentDesign({ moduleId: "M", moduleVersionId: "MV", connector: { id: "C", name: "x" } });
  const automation = { automationId: "A", flowVersionId: "FV", branchId: "B", headVersionId: "H" };
  await S.deployAutomation({ flowFetch, orgId: "O", packageId: "P", automation, component: { itemId: "F", design }, module: { assetId: "M", committedVersionId: "MV" }, envId: "E" });
  const order = calls.map((c) => c.replace(/^(\w+) .*\/(data|validate|commit|batch|deploy|B)(\/.*)?$/, "$1 $2"));
  assert.deepEqual(order, ["POST data", "POST validate", "PUT B", "POST commit", "POST batch", "POST deploy"]);
  assert.rejects(S.deployAutomation({ flowFetch, orgId: "O", packageId: "P", automation: { automationId: "A" }, component: { itemId: "F", design }, module: {}, envId: "E" }));
  calls.length = 0;
  assert.equal(await S.enableWebhook({ flowFetch, orgId: "O", packageId: "P", automationId: "A", envId: "E" }), true);
  assert.match(calls[0], /^PATCH https:\/\/api\.novacura\.com\/automations\/\/api\/v1\/organizations\/O\/environments\/E\/appPackages\/P\/apps\/A\/settings$/);
});

test("run changes nothing when package, current module, flow, automation and webhook already exist", async () => {
  const FlowTransfer = require("./flow-transfer.js");
  const src = SOURCE;
  const calls = [];
  const flowFetch = async (path, init = {}) => {
    calls.push((init.method || "GET") + " " + path);
    const json = (b) => ({ ok: true, status: 200, json: async () => b, text: async () => (typeof b === "string" ? b : JSON.stringify(b)), headers: { get: () => null } });
    if (/\/packages$/.test(path)) return json([{ id: "P", name: "NovacuraBuddy" }]);
    if (/\/packages\/P\/assets$/.test(path)) return json([{ id: "M", type: "module", name: "NbIfsProxy" }, { id: "F", type: "component", name: "Buddy IFS Proxy Read", mainBranch: { latestCommitted: { id: "FV" } } }]);
    if (/\/packages\/P\/products$/.test(path)) return json([{ id: "A", type: "automation", name: "Buddy IFS Proxy Read", mainBranch: { id: "B", headVersionId: "H", latestCommitted: { id: "AV" } } }]);
    if (/\/assets\/M$/.test(path)) return json({ mainBranch: { latestCommitted: { id: "MV" } } });
    if (/designerXml/.test(path)) return json("<Source>" + src.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") + "</Source>");
    if (/environment\/organization/.test(path)) return json([{ id: "E", name: "Test", type: 1 }]);
    if (/\/assets\/F\/status$/.test(path)) return json([{ productId: "A", environments: [{ id: "E" }] }]);
    if (/settings$/.test(path)) return json({ E: { webHook: { url: "https://run.novacura.com/E/a", isEnabled: true } } });
    return json({});
  };
  const r = await S.run({ flowFetch, orgId: "O", connector: { id: "C", name: "c" }, envId: "E" });
  assert.equal(r.webhookUrl, "https://run.novacura.com/E/a");
  assert.equal(r.needsUpdate, false);
  assert.deepEqual(calls.filter((c) => !c.startsWith("GET") && !/\/status$/.test(c)), []);
  void FlowTransfer;
});

test("run from nothing: the real modules complete the whole sequence against a simulated Flow", async () => {
  const calls = [];
  let designerEvents = 0;
  const mk = (b, headers = {}) => ({ ok: true, status: 200, headers: { get: (k) => headers[k.toLowerCase()] || null }, json: async () => b, text: async () => (typeof b === "string" ? b : JSON.stringify(b)) });
  const generic = { id: "X1", type: "module", name: "NbIfsProxy", mainBranch: { id: "B1", headVersionId: "H1", latestCommitted: { id: "LC1" } }, snapshot: "T", errors: [], headVersionId: "H1", versionId: "V1" };
  const flowFetch = async (path, init = {}) => {
    const m = init.method || "GET";
    calls.push(m + " " + path);
    if (m === "GET" && /\/packages$/.test(path)) return mk([]);
    if (m === "GET" && /\/packages\/[^/]+\/(assets|products)$/.test(path)) return mk([]);
    if (m === "POST" && /\/packages$/.test(path)) return mk({ id: "P1", name: "TESTPKG" });
    if (m === "POST" && /\/items\/[^/]+\/designer$/.test(path)) { designerEvents = JSON.parse(init.body).data.length || designerEvents; return mk({}); }
    if (m === "GET" && /\/items\/[^/]+\/designer$/.test(path)) return mk({ data: new Array(designerEvents).fill({}) }, { etag: '"E"' });
    if (m === "POST" && /\/packages\/[^/]+\/automations$/.test(path)) return mk({ id: "A1", mainBranch: { id: "B1", headVersionId: "H1" } });
    if (/\/settings$/.test(path) && m === "GET") return mk({ ENV: { webHook: { url: "https://run.novacura.com/ENV/a1", isEnabled: true } } });
    return mk(generic);
  };
  const r = await S.run({ flowFetch, orgId: "O", connector: { id: "C", name: "IFS", type: "Http.Rest" }, envId: "ENV", packageName: "TESTPKG" });
  assert.equal(r.webhookUrl, "https://run.novacura.com/ENV/a1");
  assert.ok(calls.some((c) => /POST .*\/packages$/.test(c)), "package created");
  assert.ok(calls.some((c) => /\/deploy$/.test(c)), "deployed");
  assert.ok(calls.some((c) => /PATCH .*settings$/.test(c)), "webhook enabled");
  // never touched anything outside the new package or the chosen environment
  assert.ok(!calls.some((c) => /DELETE/.test(c)));
});

test("the package create request carries icon and color (Flow answers 400 without them)", async () => {
  const FT = require("./flow-transfer.js");
  let sent;
  await FT.createPackage({ flowFetch: async (p, i) => { sent = JSON.parse(i.body); return { ok: true, json: async () => ({ id: "P" }) }; }, orgId: "O", name: "N" });
  assert.equal(sent.icon, "default");
  assert.equal(sent.color, "#141635");
});

test("a flow that exists but was never committed is committed, not skipped (live finding: latestCommitted null)", async () => {
  const calls = [];
  const json = (b, h = {}) => ({ ok: true, status: 200, headers: { get: (k) => h[k.toLowerCase()] || null }, json: async () => b, text: async () => JSON.stringify(b) });
  const flowFetch = async (path, init = {}) => {
    calls.push((init.method || "GET") + " " + path);
    if (/\/packages$/.test(path)) return json([{ id: "P", name: "NovacuraBuddy" }]);
    if (/\/packages\/P\/assets$/.test(path)) return json([{ id: "M", type: "module", name: "NbIfsProxy" }, { id: "F", type: "component", name: "Buddy IFS Proxy Read", mainBranch: { latestCommitted: null } }]);
    if (/\/products$/.test(path)) return json([{ id: "A", type: "automation", name: "Buddy IFS Proxy Read", mainBranch: { id: "B", headVersionId: "H", latestCommitted: { id: "AV" } } }]);
    if (/\/assets\/M$/.test(path)) return json({ mainBranch: { latestCommitted: { id: "MV" } } });
    if (/designerXml/.test(path)) return { ok: true, text: async () => "<Source>" + SOURCE.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") + "</Source>" };
    if (/environment\/organization/.test(path)) return json([{ id: "E", name: "Test", type: 1 }]);
    if (/\/assets\/F\/status$/.test(path)) return json([{ productId: "A", environments: [{ id: "E" }] }]);
    if (/settings$/.test(path)) return json({ E: { webHook: { url: "https://run.novacura.com/E/a", isEnabled: true } } });
    if (/\/designer$/.test(path) && !init.method) return json({}, { etag: '"E1"' });
    return json({});
  };
  await S.run({ flowFetch, orgId: "O", connector: { id: "C", name: "c" }, envId: "E" });
  const writes = calls.filter((c) => !c.startsWith("GET") && !/\/status$/.test(c));
  assert.deepEqual(writes, ["POST /admin/application/api/v2/organisations/O/items/F/designer", "POST /admin/application/api/v2/organisations/O/items/F/commit"]);
});

test("an automation that exists but was never committed is committed and deployed (live finding)", async () => {
  const calls = [];
  const json = (b) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => b, text: async () => JSON.stringify(b) });
  const flowFetch = async (path, init = {}) => {
    calls.push((init.method || "GET") + " " + path);
    if (/\/packages$/.test(path)) return json([{ id: "P", name: "NovacuraBuddy" }]);
    if (/\/packages\/P\/assets$/.test(path)) return json([{ id: "M", type: "module", name: "NbIfsProxy" }, { id: "F", type: "component", name: "Buddy IFS Proxy Read", mainBranch: { latestCommitted: { id: "FV" } } }]);
    if (/\/products$/.test(path)) return json([{ id: "A", type: "automation", name: "Buddy IFS Proxy Read", mainBranch: { id: "B", headVersionId: "H", latestCommitted: null } }]);
    if (/\/assets\/M$/.test(path)) return json({ mainBranch: { latestCommitted: { id: "MV" } } });
    if (/\/assets\/F$/.test(path)) return json({ mainBranch: { latestCommitted: { id: "FV" } } });
    if (/designerXml/.test(path)) return { ok: true, text: async () => "<Source>" + SOURCE.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") + "</Source>" };
    if (/settings$/.test(path) && !init.method) return json({ E: { webHook: { url: "https://run.novacura.com/E/a", isEnabled: true } } });
    return json({ snapshot: "T", errors: [] });
  };
  await S.run({ flowFetch, orgId: "O", connector: { id: "C", name: "c" }, envId: "E" });
  assert.ok(calls.some((c) => /POST .*\/branches\/B\/commit$/.test(c)));
  assert.ok(calls.some((c) => /POST .*\/environments\/E\/deploy$/.test(c)));
});

test("enableWebhook retries a 400 right after deployment and gives up with Flow's text", async () => {
  let n = 0;
  const ok = await S.enableWebhook({ flowFetch: async () => (++n < 3 ? { ok: false, status: 400, text: async () => "not ready" } : { ok: true, status: 204 }), orgId: "O", packageId: "P", automationId: "A", envId: "E", sleep: async () => {} });
  assert.equal(ok, true);
  assert.equal(n, 3);
  await assert.rejects(S.enableWebhook({ flowFetch: async () => ({ ok: false, status: 400, text: async () => "bad thing" }), orgId: "O", packageId: "P", automationId: "A", envId: "E", sleep: async () => {}, attempts: 2 }), /bad thing/);
});
