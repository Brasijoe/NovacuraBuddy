import test from "node:test";
import assert from "node:assert/strict";
import { createRest, pushFlow } from "./service.js";

function fakeFlow({ dropSteps } = {}) {
  const calls = [];
  let saved = null;
  let ifMatch = null;
  const res = (body, status = 200, headers = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
  const fetchImpl = async (url, opt = {}) => {
    const path = url.replace("https://build.novacura.com", "");
    calls.push(`${opt.method || "GET"} ${path}`);
    if (opt.method === "POST" && /\/(products|assets)$/.test(path)) return res({ id: "item-1" });
    if ((opt.method || "GET") === "GET" && /\/packages\/[^/]+\/assets$/.test(path)) return res([{ id: "old-1", name: "flow a", type: "application" }, { id: "m1", name: "Flow A", type: "module" }]);
    if (opt.method === "POST" && /\/designer$/.test(path)) { saved = JSON.parse(opt.body); ifMatch = opt.headers["If-Match"]; return res("", 200, { etag: '"e2"' }); }
    if (/\/designer$/.test(path)) return res({ eTag: "e1", data: dropSteps ? [] : saved ? saved.data : [] });
    if (/\/assets\/[^/]+$/.test(path)) return res({ id: "x", type: "component", name: "n", mainBranch: { headVersionId: "v9", id: "b1" } });
    return res({});
  };
  return { rest: createRest("tok", fetchImpl), calls, saved: () => saved, ifMatch: () => ifMatch };
}

const emitted = {
  data: [{ type: "step-created", id: "s1" }, { type: "step-created", id: "s2" }, { type: "arrow-created", id: "a1" }],
  resultTypeExpression: "{}",
  startParametersExpression: null,
  isInbox: false,
  componentAssetsUsed: [{ assetId: "c1", assetVersion: "v1", name: "Sub" }]
};

test("pushFlow creates the flow, saves the full data and never commits", async () => {
  const f = fakeFlow();
  const result = await pushFlow({ rest: f.rest }, { orgId: "o", packageId: "p", name: "Flow A", kind: "application" }, emitted);
  assert.equal(result.itemId, "item-1");
  assert.equal(result.assetVersion, "v9");
  assert.equal(result.steps, 2);
  assert.equal(f.saved().data.length, 3);
  assert.equal(f.ifMatch(), "e1");
  assert.deepEqual(f.saved().updates, []);
  assert.deepEqual(f.saved().assets, [{ assetId: "c1", assetVersion: "v9", usedIndirectly: false, offeredParameterType: "{}" }]);
  assert.ok(f.calls.some((c) => c.endsWith("/packages/p/products")));
  assert.ok(!f.calls.some((c) => c.includes("/commit")));
});

test("pushFlow fails when the steps did not survive the save", async () => {
  const f = fakeFlow({ dropSteps: true });
  await assert.rejects(pushFlow({ rest: f.rest }, { orgId: "o", packageId: "p", name: "Flow A", kind: "component" }, emitted), /only 0 of 2 steps/);
});

import { translateScript } from "./migration/classicScriptTranslator.js";

test("a let that appends records is not typed as text", () => {
  const { script } = translateScript("Let Costs = [a: 1] & [a: 2];\nReturn (Costs where a != 0);", {});
  assert.match(script, /^let Costs = \{/m);
  assert.doesNotMatch(script, /Costs: text/);
});

test("pushFlow with updateExisting saves into the same-named asset and creates nothing", async () => {
  const f = fakeFlow();
  const result = await pushFlow({ rest: f.rest }, { orgId: "o", packageId: "p", name: "Flow A", kind: "application" }, emitted, { updateExisting: true });
  assert.equal(result.itemId, "old-1");
  assert.equal(result.updated, true);
  assert.equal(f.saved().data.length, 3);
  assert.ok(!f.calls.some((c) => /^POST .*\/(products|assets)$/.test(c)));
  assert.ok(!f.calls.some((c) => c.includes("/commit")));
});

test("pushFlow with updateExisting creates a new asset when none of that name/kind exists", async () => {
  const f = fakeFlow();
  const result = await pushFlow({ rest: f.rest }, { orgId: "o", packageId: "p", name: "Other", kind: "application" }, emitted, { updateExisting: true });
  assert.equal(result.itemId, "item-1");
  assert.equal(result.updated, false);
});

test("pushFlow with commit commits once and fails loudly when the steps are gone afterwards", async () => {
  // eTag read, commit POST, then the read-back after the commit
  let designerReads = 0;
  const calls = [];
  const res = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
  let saved = null;
  const fetchImpl = async (url, opt = {}) => {
    const path = url.replace("https://build.novacura.com", "");
    calls.push(`${opt.method || "GET"} ${path}`);
    if ((opt.method || "GET") === "GET" && /\/packages\/[^/]+\/assets$/.test(path)) return res([{ id: "old-1", name: "Flow A", type: "application" }]);
    if (opt.method === "POST" && /\/designer$/.test(path)) { saved = JSON.parse(opt.body); return res("", 200); }
    if (opt.method === "POST" && /\/commit$/.test(path)) return res({});
    if (/\/designer$/.test(path)) { designerReads++; return res({ eTag: "e" + designerReads, data: designerReads >= 5 ? [] : saved ? saved.data : [] }); }
    if (/\/assets\/[^/]+$/.test(path)) return res({ mainBranch: { headVersionId: "v9" } });
    return res({});
  };
  const rest = createRest("tok", fetchImpl);
  await assert.rejects(
    pushFlow({ rest }, { orgId: "o", packageId: "p", name: "Flow A", kind: "application" }, emitted, { updateExisting: true, commit: true }),
    /committed but now reads back with only 0 of 2 steps/
  );
  assert.equal(calls.filter((c) => /POST .*\/commit$/.test(c)).length, 1);
});

function appendingFlow(initial) {
  const res = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
  const state = { data: [...initial], posts: [] };
  const fetchImpl = async (url, opt = {}) => {
    const path = url.replace("https://build.novacura.com", "");
    if ((opt.method || "GET") === "GET" && /\/packages\/[^/]+\/assets$/.test(path)) return res([{ id: "old-1", name: "Flow A", type: "application" }]);
    if (opt.method === "POST" && /\/designer$/.test(path)) { const b = JSON.parse(opt.body); state.posts.push(b.data); state.data.push(...b.data); return res("", 200); }
    if (/\/designer$/.test(path)) return res({ eTag: "e", data: state.data });
    if (/\/assets\/[^/]+$/.test(path)) return res({ mainBranch: { headVersionId: "v9" } });
    return res({});
  };
  return { rest: createRest("tok", fetchImpl), state };
}
const target = { orgId: "o", packageId: "p", name: "Flow A", kind: "application" };
const mk = (data) => ({ data, resultTypeExpression: "{}", startParametersExpression: null, isInbox: false, componentAssetsUsed: [] });

test("overwrite makes the flow match the translation: removes what is gone, never appends duplicates", async () => {
  const f = appendingFlow([{ type: "step-created", id: "s1" }, { type: "step-created", id: "old" }, { type: "arrow-created", id: "a1" }, { type: "arrow-created", id: "aold" }]);
  const flow = mk([{ type: "step-created", id: "s1", configuration: { c: 1 } }, { type: "step-created", id: "s2" }, { type: "arrow-created", id: "a1" }, { type: "arrow-created", id: "a2" }]);
  const result = await pushFlow({ rest: f.rest }, target, flow, { updateExisting: true });
  assert.equal(result.updated, true);
  assert.deepEqual(f.state.posts[0].map((e) => `${e.type}:${e.id || e.stepId}`), ["arrow-deleted:aold", "step-deleted:old", "configuration-changed:s1", "step-created:s2", "arrow-created:a2"]);
});

test("importing the same flow again over itself changes nothing", async () => {
  const flow = mk([{ type: "step-created", id: "s1" }, { type: "step-created", id: "s2" }, { type: "arrow-created", id: "a1" }]);
  const f = appendingFlow(flow.data);
  const result = await pushFlow({ rest: f.rest }, target, flow, { updateExisting: true });
  assert.equal(result.unchanged, true);
  assert.equal(f.state.posts.length, 0);
});
