const test = require("node:test");
const assert = require("node:assert");
const P = require("./flow-proxy.js");

test("only listed operations and arguments are accepted", () => {
  assert.throws(() => P.pathFor("raw.get", {}), /not allowed/);
  assert.throws(() => P.pathFor("projection.byName", { name: "A/../B" }), /letters, digits/);
  assert.throws(() => P.pathFor("projection.byName", { name: "A", path: "/x" }), /does not take path/);
  assert.throws(() => P.pathFor("qr.get", { id: "1; drop" }), /whole number/);
});

test("paths are built from validated arguments and quotes are escaped", () => {
  assert.match(P.pathFor("projection.search", { prefix: "O'Brien" }), /startswith\(tolower\(ProjectionName\),'o''brien'\)/);
  assert.equal(P.pathFor("qr.get", { id: 12 }), "/main/ifsapplications/projection/v1/QuickReportHandling.svc/QuickReportSet(QuickReportId=12)");
  assert.match(P.pathFor("flowdeps.bpaDiagram", { processKey: "a b", version: "1" }), /ProcessKey='a%20b',Version='1'\)\/BpaDiagram$/);
});

test("the client sends the api key, pages through next and merges value arrays", async () => {
  const sent = [];
  const answers = [
    { ok: true, status: 200, next: "p2", body: JSON.stringify({ value: [{ a: 1 }] }) },
    { ok: true, status: 200, next: null, body: JSON.stringify({ value: [{ a: 2 }] }) }
  ];
  const fetchImpl = async (url, init) => { sent.push({ url, init }); return { ok: true, status: 200, text: async () => JSON.stringify(answers[sent.length - 1]) }; };
  const c = P.createFlowProxyClient({ url: "https://run.example/env/abcd1234", apiKey: "K", fetchImpl, paging: true });
  const res = await c.callJson("flowdeps.routingAddresses", {});
  assert.deepEqual(res.value, [{ a: 1 }, { a: 2 }]);
  assert.equal(sent[0].init.headers["x-api-key"], "K");
  assert.equal(JSON.parse(sent[1].init.body).page, "p2");
});

test("errors keep the IFS status; a refused key and a non-envelope are reported", async () => {
  const mk = (res) => P.createFlowProxyClient({ url: "https://x.example/e", apiKey: "K", fetchImpl: async () => res });
  await assert.rejects(mk({ ok: true, status: 200, text: async () => JSON.stringify({ ok: false, status: 404, error: "gone" }) }).call("ifs.version", {}), (e) => e.status === 404 && /gone/.test(e.message));
  await assert.rejects(mk({ ok: false, status: 401, text: async () => "" }).call("ifs.version", {}), /refused the API key/);
  await assert.rejects(mk({ ok: true, status: 200, text: async () => "{}" }).call("ifs.version", {}), /not an envelope/);
  assert.throws(() => P.createFlowProxyClient({ url: "http://x", apiKey: "K" }), /https/);
});

test("the automation's { Response: text } wrapper is unwrapped (live shape, 2026-12-28)", () => {
  const inner = JSON.stringify({ ok: true, status: 200, error: null, etag: null, next: null, body: "{\"value\":[]}" });
  const r = P.parseResponse(JSON.stringify({ Response: inner }));
  assert.equal(r.ok, true);
  assert.equal(r.body, "{\"value\":[]}");
});

test("the request carries only op and args (Flow rejects extra fields with 400)", () => {
  const P = require("./flow-proxy.js");
  assert.deepEqual(Object.keys(P.buildRequest("ifs.version", {})), ["op", "args"]);
  assert.deepEqual(Object.keys(P.buildRequest("ifs.version", {}, { page: "p2", etag: "e" })), ["op", "args"]);
  assert.deepEqual(Object.keys(P.buildRequest("ifs.version", {}, { page: "p2" }, { paging: true })), ["op", "args", "page"]);
});

test("ifsOriginOf reads the IFS address from an OData answer", () => {
  const { ifsOriginOf } = require("./flow-proxy.js");
  assert.equal(ifsOriginOf({ "@odata.context": "https://ifs.example.com/main/ifsapplications/projection/v1/FndSettings.svc/$metadata#FndSettingsSet" }), "https://ifs.example.com");
  assert.equal(ifsOriginOf({ value: [] }), null);
  assert.equal(ifsOriginOf({ "@odata.context": "$metadata#x" }), null);
});

test("createFlowFetch sends an IFS call through the rest operation and answers like fetch", async () => {
  const { createFlowFetch } = require("./flow-proxy.js");
  const seen = [];
  const client = { rest: async (args) => { seen.push(args); return args.method === "GET" ? { ok: true, status: 200, body: '{"value":[1]}' } : { ok: true, status: 204, body: "" }; } };
  const f = createFlowFetch({ getClient: async () => client });
  const r = await f("https://ifs.example.com/main/ifsapplications/projection/v1/PermissionSetHandling.svc/PermissionSets?$top=1", { headers: { Authorization: "Bearer x", Accept: "application/json" } });
  assert.deepEqual(await r.json(), { value: [1] });
  assert.deepEqual(seen[0], { method: "GET", path: "/PermissionSetHandling.svc/PermissionSets?$top=1", accept: "application/json" }); // no Authorization is sent to Flow
  const w = await f("https://ifs.example.com/main/ifsapplications/projection/v1/PermissionSetHandling.svc/GrantProjections", { method: "POST", headers: { "Content-Type": "application/json", "If-Match": 'W/"1"' }, body: "{}" });
  assert.equal(w.status, 204);
  assert.deepEqual(seen[1], { method: "POST", path: "/PermissionSetHandling.svc/GrantProjections", body: "{}", contentType: "application/json", etag: 'W/"1"' });
});

test("createFlowFetch refuses paths outside the projections and reports a refusal or an old module", async () => {
  const { createFlowFetch } = require("./flow-proxy.js");
  let answer = { ok: false, status: 400, error: "GET /Foo.svc/X is not allowed." };
  const f = createFlowFetch({ getClient: async () => ({ rest: async () => answer }) });
  await assert.rejects(() => f("https://ifs.example.com/auth/realms/x/token", {}), (e) => e.code === "NOT_VIA_FLOW");
  await assert.rejects(() => f("https://ifs.example.com/main/ifsapplications/projection/v1/Foo.svc/X"), (e) => e.code === "NOT_VIA_FLOW" && /not allowed through the Flow endpoint/.test(e.message));
  answer = { ok: false, status: 400, error: "Operation rest is not allowed or an argument is invalid." };
  await assert.rejects(() => f("https://ifs.example.com/main/ifsapplications/projection/v1/Foo.svc/X"), (e) => e.code === "NEEDS_MODULE_UPDATE");
  answer = { ok: false, status: 404, error: "not here" };
  const r = await f("https://ifs.example.com/main/ifsapplications/projection/v1/Foo.svc/X");
  assert.equal(r.status, 404);
  assert.equal(await r.text(), "not here");
});

test("the rest operation validates its arguments", () => {
  const { validate } = require("./flow-proxy.js");
  assert.doesNotThrow(() => validate("rest", { method: "GET", path: "/PermissionSetHandling.svc/PermissionSets" }));
  assert.throws(() => validate("rest", { method: "DELETE", path: "/X.svc/Y" }), /method/);
  assert.throws(() => validate("rest", { method: "GET", path: "/X.svc/../Y" }), /path/);
  assert.throws(() => validate("rest", { method: "GET", path: "nope" }), /path/);
});

test("Permission Check reads work the same on a Via Flow instance (shared client, paging through @odata.nextLink)", async () => {
  const { createFlowFetch } = require("./flow-proxy.js");
  const IfsClient = require("./ifs-client.js");
  const IfsPermissions = require("./ifs-permissions.js");
  const calls = [];
  const fakeIfs = async (args) => {
    calls.push(`${args.method} ${args.path}`);
    if (args.path.endsWith("/$metadata")) return { ok: true, status: 200, body: '<Edmx><EntitySet Name="UserSet" EntityType="X.User"/></Edmx>' };
    if (args.path.includes("UserSet") && !args.path.includes("skip")) return { ok: true, status: 200, body: JSON.stringify({ value: [{ Identity: "ALICE", Description: "Alice" }], "@odata.nextLink": "https://ifs.example.com/main/ifsapplications/projection/v1/PermissionSetHandling.svc/UserSet?$skip=1" }) };
    if (args.path.includes("skip")) return { ok: true, status: 200, body: JSON.stringify({ value: [{ Identity: "BOB", Description: "" }] }) };
    return { ok: false, status: 404, error: "nope" };
  };
  const flowFetch = createFlowFetch({ getClient: async () => ({ rest: fakeIfs }) });
  const client = IfsClient.createIfsClient({ baseUrl: "https://ifs.example.com", getToken: async () => "via-flow", clearToken() {}, fetchImpl: flowFetch });
  const sets = await IfsPermissions.entitySets(client);
  const users = await IfsPermissions.listUsers(client, sets);
  assert.deepEqual(users, [{ id: "ALICE", name: "Alice" }, { id: "BOB", name: "BOB" }]);
  assert.equal(calls.length, 3);
});
