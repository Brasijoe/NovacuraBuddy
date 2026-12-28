(function (global) {
  // Creates the Flow side of the Flow proxy in a customer's Flow organisation (design: project files
  // ifs-projections/ifs-proxy-via-flow-design.md). Every request below is one that was sent live in Flowington on
  // 2026-12-28, either by Flow's own web app (captured) or by our own calls (worked); see
  // ifs-projections/flow-requests-captured-2026-12-28.md. NOT YET captured, so not here: switching the webhook on,
  // the automation's own commit + deploy sequence, creating the access key (a guided manual step by decision).
  const req = (path, name) => (typeof require === "function" ? require(path) : global[name]);
  const FlowModules = req("./flow-modules.js", "FlowModules");
  const ModuleSource = req("./flow-proxy-module.js", "FlowProxyModuleSource");
  const { throwWithResponseBody } = req("./flow-connect-rest.js", "FlowConnectRest");

  const NAMES = { package: "NovacuraBuddy", module: "NbIfsProxy", component: "Buddy IFS Proxy Read", automation: "Buddy IFS Proxy Read" };
  const START_PARAMS = "{ op: text, args: text }";
  const RESULT_TYPE = "{ Response: text }";
  const APP = (orgId) => `/admin/application/api/v2/organisations/${orgId}`;
  const JSON_HEADERS = { "Content-Type": "application/json" };
  const uuid = () => (global.crypto && global.crypto.randomUUID ? global.crypto.randomUUID() : require("crypto").randomUUID());

  async function ok(res, what) { if (!res.ok) await throwWithResponseBody(res, what); return res; }

  /** The flow's designer data: start (op, args) -> script step calling NbIfsProxy.Run on the chosen connector -> end.
   *  `connector` is { id, name, type } of the IFS REST connector; matched to the module only by ids. */
  function componentDesign({ moduleId, moduleVersionId, connector, newId = uuid }) {
    const start = newId(), run = newId(), end = newId();
    const data = [
      { type: "step-created", id: start, stepType: "start", location: { x: 32, y: 128 }, label: "", configuration: { type: "start-step-configuration", startConfiguration: { type: "params", expression: START_PARAMS }, attribution: null } },
      { type: "step-created", id: run, stepType: "script", location: { x: 300, y: 128 }, label: "Run IFS operation", configuration: { type: "script-step-configuration", targetVariableName: "Response", script: `return ${NAMES.module}.Run(op, args, null);`, connector: { id: connector.id, name: connector.name, type: connector.type || "Http.Rest" }, loadingMessage: "", attribution: null } },
      { type: "step-created", id: end, stepType: "end", location: { x: 640, y: 128 }, label: "", configuration: null },
      { type: "arrow-created", id: newId(), arrowKind: "sequence", fromStep: start, toStep: run, joints: [], attachment: null },
      { type: "arrow-created", id: newId(), arrowKind: "sequence", fromStep: run, toStep: end, joints: [], attachment: null },
      { type: "module-added", name: NAMES.module, moduleId },
      { type: "output-variables-modified", outputVariables: ["Response"] }
    ];
    return {
      assets: [{ assetId: moduleId, assetVersion: moduleVersionId, usedIndirectly: false, offeredParameterType: "any", requiredResultType: "any" }],
      data, parameterTypeExpression: START_PARAMS, resultTypeExpression: RESULT_TYPE,
      errors: 0, isInbox: false, hasSuitcase: false, architecture: "sequential"
    };
  }

  /** Module NbIfsProxy: found or created in the package, source written and committed (the verified module sequence). */
  async function ensureModule({ flowFetch, orgId, packageId }) {
    const asset = await FlowModules.findOrCreateModule({ flowFetch, orgId, packageId, projectionName: NAMES.module });
    const branch = await FlowModules.commitModuleCode({ flowFetch, orgId, packageId, assetId: asset.id, flowScriptCode: ModuleSource.SOURCE });
    const fresh = await FlowModules.getModuleAsset({ flowFetch, orgId, packageId, assetId: asset.id });
    const committed = fresh.mainBranch && fresh.mainBranch.latestCommitted;
    return { assetId: asset.id, headVersionId: branch.headVersionId, committedVersionId: committed && committed.id };
  }

  /** The flow ("component"): created, saved with the full design (no events appended to an existing item), then committed
   *  the way the Designer's Commit button does: a designer save with no new events, then POST items/{id}/commit. */
  async function ensureComponent({ flowFetch, orgId, packageId, module, connector }) {
    const base = APP(orgId);
    const created = await ok(await flowFetch(`${base}/packages/${packageId}/assets`, {
      method: "POST", headers: JSON_HEADERS,
      body: JSON.stringify({ name: NAMES.component, description: "Novacura Buddy: runs allowed IFS operations through the IFS connector.", color: "#0A68FF", type: "component", tagIds: [] })
    }), "Could not create the proxy flow");
    const item = (await created.json()).id;
    const design = componentDesign({ moduleId: module.assetId, moduleVersionId: module.committedVersionId, connector });
    await ok(await flowFetch(`${base}/items/${item}/designer`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(design) }), "Could not save the proxy flow");
    const get = await ok(await flowFetch(`${base}/items/${item}/designer`), "Could not read the proxy flow back");
    const etag = get.headers.get("etag");
    const saved = await get.json();
    if (!saved.data || saved.data.length !== design.data.length) throw new Error(`The saved proxy flow has ${saved.data ? saved.data.length : 0} events, expected ${design.data.length}; not committing.`);
    await ok(await flowFetch(`${base}/items/${item}/designer`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ ...design, data: [] }) }), "Could not flush the proxy flow");
    await ok(await flowFetch(`${base}/items/${item}/commit`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ message: "Buddy IFS proxy flow", eTag: etag }) }), "Could not commit the proxy flow");
    return { itemId: item, design };
  }

  /** The automation linked to the committed flow (3 requests, captured from Flow's New > Automation). */
  async function createAutomation({ flowFetch, orgId, packageId, component, module }) {
    const base = APP(orgId);
    const asset = await (await ok(await flowFetch(`${base}/packages/${packageId}/assets/${component.itemId}`), "Could not read the proxy flow")).json();
    const flowVersion = asset.mainBranch.latestCommitted.id;
    const body = {
      name: NAMES.automation, description: "", tagIds: [], type: "automation", color: "#000000",
      assetDto: {
        assetId: component.itemId, assetVersionId: flowVersion,
        offeredParameterType: component.design.parameterTypeExpression, requiredResultType: component.design.resultTypeExpression,
        assets: [{ assetId: module.assetId, assetVersion: module.committedVersionId, usedIndirectly: false, offeredParameterType: "any", requiredResultType: "any", assetVersionId: module.committedVersionId, assets: [] }]
      }
    };
    const res = await (await ok(await flowFetch(`${base}/packages/${packageId}/automations`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) }), "Could not create the automation")).json();
    await ok(await flowFetch(`/admin/version/api/v2/organization/${orgId}/versions/batch`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify([{ itemId: component.itemId, versionId: flowVersion }]) }), "Version lookup failed");
    return { automationId: res.id, flowVersionId: flowVersion };
  }

  /** The webhook address of the automation in one environment, or null when its webhook is not switched on. */
  async function webhookUrl({ flowFetch, orgId, packageId, automationId, envId }) {
    const res = await flowFetch(`https://api.novacura.com/automations//api/v1/organizations/${orgId}/appPackages/${packageId}/apps/${automationId}/settings`, { headers: { "X-EnvId": envId, Accept: "application/json" } });
    if (!res.ok) throw new Error(`Flow did not return the automation settings (HTTP ${res.status}).`);
    const s = (await res.json())[envId];
    return s && s.webHook && s.webHook.isEnabled && s.webHook.url ? s.webHook.url : null;
  }

  const api = { NAMES, componentDesign, ensureModule, ensureComponent, createAutomation, webhookUrl };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof global !== "undefined") global.FlowProxySetup = api;
})(typeof window !== "undefined" ? window : globalThis);
