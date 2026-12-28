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

  /** Flush (a designer save with no new events, If-Match the current etag), read the new etag, commit with it. Live-verified 2026-12-28:
   *  without If-Match the flush answers 412 "Another user has changed the document". */
  async function commitComponent({ flowFetch, orgId, itemId, design, etag }) {
    const base = APP(orgId);
    let tag = etag;
    if (!tag) tag = (await ok(await flowFetch(`${base}/items/${itemId}/designer`), "Could not read the proxy flow")).headers.get("etag");
    await ok(await flowFetch(`${base}/items/${itemId}/designer`, { method: "POST", headers: { ...JSON_HEADERS, "If-Match": tag }, body: JSON.stringify({ ...design, data: [] }) }), "Could not flush the proxy flow");
    const fresh = (await ok(await flowFetch(`${base}/items/${itemId}/designer`), "Could not read the proxy flow after saving")).headers.get("etag");
    await ok(await flowFetch(`${base}/items/${itemId}/commit`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ message: "Buddy IFS proxy flow", eTag: fresh || tag }) }), "Could not commit the proxy flow");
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
    await commitComponent({ flowFetch, orgId, itemId: item, design, etag });
    return { itemId: item, design };
  }

  const typesOf = (component) => ({ param: (component.design && component.design.parameterTypeExpression) || START_PARAMS, result: (component.design && component.design.resultTypeExpression) || RESULT_TYPE });

  /** The automation linked to the committed flow (3 requests, captured from Flow's New > Automation). */
  async function createAutomation({ flowFetch, orgId, packageId, component, module }) {
    const base = APP(orgId);
    const asset = await (await ok(await flowFetch(`${base}/packages/${packageId}/assets/${component.itemId}`), "Could not read the proxy flow")).json();
    const flowVersion = asset.mainBranch.latestCommitted.id;
    const body = {
      name: NAMES.automation, description: "", tagIds: [], type: "automation", color: "#000000",
      assetDto: {
        assetId: component.itemId, assetVersionId: flowVersion,
        offeredParameterType: typesOf(component).param, requiredResultType: typesOf(component).result,
        assets: [{ assetId: module.assetId, assetVersion: module.committedVersionId, usedIndirectly: false, offeredParameterType: "any", requiredResultType: "any", assetVersionId: module.committedVersionId, assets: [] }]
      }
    };
    const res = await (await ok(await flowFetch(`${base}/packages/${packageId}/automations`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) }), "Could not create the automation")).json();
    await ok(await flowFetch(`/admin/version/api/v2/organization/${orgId}/versions/batch`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify([{ itemId: component.itemId, versionId: flowVersion }]) }), "Version lookup failed");
    let branch = res.mainBranch;
    if (!branch || !branch.id || !branch.headVersionId) { // the create answer's shape is not captured: read the product back
      const list = await (await ok(await flowFetch(`${base}/packages/${packageId}/products`), "Could not read the new automation back")).json();
      const found = (Array.isArray(list) ? list : []).find((p) => p.id === res.id);
      branch = found && found.mainBranch;
    }
    return { automationId: res.id, flowVersionId: flowVersion, branchId: branch && branch.id, headVersionId: branch && branch.headVersionId };
  }

  /** The webhook address of the automation in one environment, or null when its webhook is not switched on. */
  async function webhookUrl({ flowFetch, orgId, packageId, automationId, envId }) {
    const res = await flowFetch(`https://api.novacura.com/automations//api/v1/organizations/${orgId}/appPackages/${packageId}/apps/${automationId}/settings`, { headers: { "X-EnvId": envId, Accept: "application/json" } });
    if (!res.ok) throw new Error(`Flow did not return the automation settings (HTTP ${res.status}).`);
    const s = (await res.json())[envId];
    return s && s.webHook && s.webHook.isEnabled && s.webHook.url ? s.webHook.url : null;
  }

  /** Commits the automation and deploys it to one environment, in the order Flow's own Deployments board uses (captured 2026-12-28). */
  async function deployAutomation({ flowFetch, orgId, packageId, automation, component, module, envId }) {
    const base = APP(orgId);
    const item = automation.automationId;
    const branchId = automation.branchId, headId = automation.headVersionId;
    if (!branchId || !headId) throw new Error("The automation's branch is unknown, so it cannot be committed.");
    const usages = { rootComponentId: component.itemId, assetUsages: [
      { assetId: component.itemId, versionId: automation.flowVersionId, usedIndirectly: false },
      { assetId: module.assetId, versionId: module.committedVersionId, usedIndirectly: true }] };
    const post = (url, body, what, method = "POST") => flowFetch(url, { method, headers: JSON_HEADERS, body: JSON.stringify(body) }).then((r) => ok(r, what));
    await post(`${base}/items/${item}/data/${headId}`, usages, "Could not store the automation data");
    const validated = await (await post(`${base}/items/${item}/branches/${branchId}/validate`, { assets: [{ assetId: component.itemId, requiredResultType: typesOf(component).result, offeredParameterType: typesOf(component).param }] }, "Automation validation failed")).json();
    if (!validated.snapshot) throw new Error("Flow's validation gave no snapshot, so the automation cannot be committed.");
    if ((validated.errors || []).length) throw new Error("Flow reports errors in the automation: " + JSON.stringify(validated.errors).slice(0, 300));
    await post(`${base}/items/${item}/branches/${branchId}`, { resultType: "{}", parameterType: "{}", numberOfErrors: (validated.errors || []).length, snapshotToken: validated.snapshot, isInbox: false, headVersionId: headId, hasSuitcase: false }, "Could not update the automation branch", "PUT");
    await post(`${base}/items/${item}/branches/${branchId}/commit`, { headVersionId: headId, commitMessage: `Auto committed v1 of ${NAMES.component}` }, "Could not commit the automation");
    await post(`/admin/version/api/v2/organization/${orgId}/versions/batch`, [{ itemId: item, versionId: headId }], "Version lookup failed");
    await post(`${base}/packages/${packageId}/products/${item}/versions/${headId}/environments/${envId}/deploy`, { versionNumber: "1", assets: [
      { assetVersion: automation.flowVersionId, usedIndirectly: false, assetId: component.itemId },
      { assetVersion: module.committedVersionId, usedIndirectly: true, assetId: module.assetId }] }, "Deploy failed");
    return { deployed: true };
  }

  /** Switches the webhook on for one environment (captured 2026-12-28: PATCH settings, 204). Right after a deployment Flow can
   *  answer 400/404/409 for a moment, so those are retried for about 20 seconds before the answer is reported. */
  async function enableWebhook({ flowFetch, orgId, packageId, automationId, envId, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), attempts = 8 }) {
    const url = `https://api.novacura.com/automations//api/v1/organizations/${orgId}/environments/${envId}/appPackages/${packageId}/apps/${automationId}/settings`;
    let last;
    for (let i = 0; i < attempts; i++) {
      last = await flowFetch(url, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify({ webHook: { enableTraceIdLogging: false, agentGroupId: null, isEnabled: true } }) });
      if (last.ok) return true;
      if (![400, 404, 409].includes(last.status) || i === attempts - 1) break;
      await sleep(2500);
    }
    await throwWithResponseBody(last, "Could not enable the webhook");
  }

  /** Is the automation deployed to this environment? (verified live: POST packages/{pkg}/assets/{component}/status lists its products' environments) */
  async function isDeployed({ flowFetch, orgId, packageId, componentId, automationId, envId }) {
    const envs = await FlowEnvironments.listEnvironments({ flowFetch, orgId });
    const env = envs.find((e) => e.id === envId);
    if (!env) return false;
    const res = await flowFetch(`${APP(orgId)}/packages/${packageId}/assets/${componentId}/status`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ environments: [{ id: env.id, name: env.name, type: env.type, kind: env.kind, accessType: env.accessType, order: env.order }] }) });
    if (!res.ok) return false;
    const body = await res.json().catch(() => []);
    const own = (Array.isArray(body) ? body : []).find((p) => p.productId === automationId);
    return !!(own && (own.environments || []).some((e) => String(e.id) === String(envId)));
  }

  /** An automation that is already committed but not deployed to this environment: only the deploy half. */
  async function deployCommitted({ flowFetch, orgId, packageId, automation, component, module, envId, versionId }) {
    const post = (url, body, what) => flowFetch(url, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) }).then((r) => ok(r, what));
    await post(`/admin/version/api/v2/organization/${orgId}/versions/batch`, [{ itemId: automation.automationId, versionId }], "Version lookup failed");
    await post(`${APP(orgId)}/packages/${packageId}/products/${automation.automationId}/versions/${versionId}/environments/${envId}/deploy`, { versionNumber: "1", assets: [
      { assetVersion: automation.flowVersionId, usedIndirectly: false, assetId: component.itemId },
      { assetVersion: module.committedVersionId, usedIndirectly: true, assetId: module.assetId }] }, "Deploy failed");
    return { deployed: true };
  }


  /** Brings an older install up to this Buddy's module: commits the new module code, points the flow at the new module version,
   *  commits the flow, then commits the automation again against the new flow version and deploys it to the chosen environment.
   *  Nothing is deleted or recreated; the webhook address stays the same. Needs the state read by inspect(). */
  async function updateToCurrent({ flowFetch, orgId, packageId, envId, st, log = () => {} }) {
    const base = APP(orgId);
    if (!st.component || !st.automation) throw new Error("The module can only be updated together with the proxy flow and its automation, which are not both there.");
    log("Committing the new module version");
    const module = await ensureModule({ flowFetch, orgId, packageId });
    if (!module.committedVersionId) throw new Error("The new module version could not be committed.");
    log("Pointing the flow at the new module version");
    const cur = await (await ok(await flowFetch(`${base}/items/${st.component.itemId}/designer`), "Could not read the proxy flow")).json();
    const eTag = (await flowFetch(`${base}/items/${st.component.itemId}/designer`)).headers.get("etag");
    if (!Array.isArray(cur.data) || cur.data.length < 2) throw new Error("The proxy flow's content could not be read, nothing was changed in it.");
    const assets = (cur.assets || []).map((r) => (r.assetId === module.assetId ? { ...r, assetVersion: module.committedVersionId } : r));
    const design = { assets, parameterTypeExpression: cur.parameterTypeExpression || START_PARAMS, resultTypeExpression: cur.resultTypeExpression || RESULT_TYPE, errors: Number.isFinite(cur.errors) ? cur.errors : 0, isInbox: !!cur.isInbox, hasSuitcase: !!cur.hasSuitcase, architecture: cur.architecture || "sequential", data: cur.data };
    await ok(await flowFetch(`${base}/items/${st.component.itemId}/designer`, { method: "POST", headers: { ...JSON_HEADERS, ...(eTag ? { "If-Match": eTag } : {}) }, body: JSON.stringify(design) }), "Could not save the proxy flow");
    const back = await (await ok(await flowFetch(`${base}/items/${st.component.itemId}/designer`), "Could not read the proxy flow back")).json();
    if (!back.data || back.data.length < cur.data.length) throw new Error("After the save the proxy flow has fewer events than before. Nothing was committed.");
    await commitComponent({ flowFetch, orgId, itemId: st.component.itemId, design });
    log("Committing the automation against the new flow version");
    const asset = await (await ok(await flowFetch(`${base}/packages/${packageId}/assets/${st.component.itemId}`), "Could not read the proxy flow")).json();
    const flowVersionId = asset.mainBranch && asset.mainBranch.latestCommitted && asset.mainBranch.latestCommitted.id;
    if (!flowVersionId) throw new Error("The proxy flow has no committed version to link the automation to.");
    const products = await FlowTransfer.listProducts({ flowFetch, orgId, packageId });
    const auto = products.find((x) => x.id === st.automation.automationId);
    const branch = auto && auto.mainBranch;
    if (!branch || !branch.id || !branch.headVersionId) throw new Error("The automation's branch could not be read.");
    const component = { itemId: st.component.itemId, design };
    await deployAutomation({ flowFetch, orgId, packageId, automation: { automationId: st.automation.automationId, branchId: branch.id, headVersionId: branch.headVersionId, flowVersionId }, component, module, envId });
    return { module };
  }

  const FlowTransfer = req("./flow-transfer.js", "FlowTransfer");
  const FlowEnvironments = req("./flow-environments.js", "FlowEnvironments");
  const norm = (t) => String(t || "").replace(/\r\n/g, "\n").trim();

  /** What is already in the customer's Flow: package, module (current or older than this Buddy's), flow, automation, webhook. Read only. */
  async function inspect({ flowFetch, orgId, envId, packageName = NAMES.package }) {
    const packages = await FlowTransfer.listPackages({ flowFetch, orgId });
    const pkg = packages.find((p) => p.name === packageName);
    if (!pkg) return { packageId: null, module: { state: "missing" }, component: null, automation: null, webhookUrl: null };
    const assets = await FlowModules.listAssets({ flowFetch, orgId, packageId: pkg.id });
    const products = await FlowTransfer.listProducts({ flowFetch, orgId, packageId: pkg.id });
    const modAsset = FlowModules.findModuleInList(assets, NAMES.module);
    let module = { state: "missing" };
    if (modAsset) {
      const full = await FlowModules.getModuleAsset({ flowFetch, orgId, packageId: pkg.id, assetId: modAsset.id });
      const committed = full.mainBranch && full.mainBranch.latestCommitted;
      let state = "outdated";
      if (committed) {
        try { state = norm(await FlowTransfer.readModuleSource({ flowFetch, orgId, assetId: modAsset.id, versionId: committed.id })) === norm(ModuleSource.SOURCE) ? "current" : "outdated"; } catch { state = "unknown"; }
      }
      module = { state, assetId: modAsset.id, committedVersionId: committed && committed.id };
    }
    const comp = assets.find((a) => a.type === "component" && a.name === NAMES.component);
    const auto = products.find((p) => p.name === NAMES.automation && (!p.type || p.type === "automation"));
    let webhook = null, deployedHere = false;
    if (auto && envId) { try { webhook = await webhookUrl({ flowFetch, orgId, packageId: pkg.id, automationId: auto.id, envId }); } catch { webhook = null; } }
    const compCommitted = comp ? !!(comp.mainBranch && comp.mainBranch.latestCommitted) : false;
    let compConnector = null; // the connector the flow's script step is bound to
    if (comp) {
      try {
        const d = await (await flowFetch(`${APP(orgId)}/items/${comp.id}/designer`)).json();
        const stepEvent = (d.data || []).find((e) => e.stepType === "script" && e.configuration && e.configuration.connector);
        if (stepEvent) compConnector = { id: stepEvent.configuration.connector.id, name: stepEvent.configuration.connector.name };
      } catch { compConnector = null; }
    }
    if (auto && comp && envId && auto.mainBranch && auto.mainBranch.latestCommitted) { try { deployedHere = await isDeployed({ flowFetch, orgId, packageId: pkg.id, componentId: comp.id, automationId: auto.id, envId }); } catch { deployedHere = false; } }
    return { packageId: pkg.id, module, component: comp ? { itemId: comp.id, committed: compCommitted, connector: compConnector } : null, automation: auto ? { automationId: auto.id, branchId: auto.mainBranch && auto.mainBranch.id, headVersionId: auto.mainBranch && auto.mainBranch.headVersionId, committed: !!(auto.mainBranch && auto.mainBranch.latestCommitted), committedVersionId: auto.mainBranch && auto.mainBranch.latestCommitted && auto.mainBranch.latestCommitted.id, deployed: deployedHere } : null, webhookUrl: webhook };
  }

  /** Sets up only what is missing, never overwrites: an older module is reported (needsUpdate), not changed.
   *  progress({ part, status, detail }) reports every part live: part is package | module | flow | automation | deploy | webhook,
   *  status is running | found | created | committed | skipped | failed (failed carries the error text in detail). */
  async function run({ flowFetch, orgId, connector, envId, packageName = NAMES.package, updateModule = false, log = () => {}, progress = () => {} }) {
    const step = async (part, fn) => {
      progress({ part, status: "running" });
      try { const r = await fn(); progress({ part, status: r.status, detail: r.detail }); return r.value; }
      catch (e) { progress({ part, status: "failed", detail: String((e && e.message) || e), service: e && e.service, httpStatus: e && e.status }); e.part = part; throw e; }
    };
    let st = await inspect({ flowFetch, orgId, envId, packageName });
    if (st.module.state === "outdated" && !updateModule) { log("The NbIfsProxy module in Flow is older than this Buddy's. Nothing was changed."); return { needsUpdate: true, ...st }; }
    if (st.module.state === "outdated") { // asked for by the user in the guide
      const done = await updateToCurrent({ flowFetch, orgId, packageId: st.packageId, envId, st, log });
      return { needsUpdate: false, updated: true, packageId: st.packageId, webhookUrl: st.webhookUrl || (await webhookUrl({ flowFetch, orgId, packageId: st.packageId, automationId: st.automation.automationId, envId })) };
    }
    if (st.component && st.component.connector && connector && st.component.connector.id !== connector.id) {
      log(`The flow in Flow is bound to the connector ${st.component.connector.name}, not ${connector.name}. Nothing was changed.`);
      return { needsUpdate: false, connectorMismatch: { existing: st.component.connector, chosen: { id: connector.id, name: connector.name } }, packageId: st.packageId, webhookUrl: null };
    }
    const packageId = await step("package", async () => {
      if (st.packageId) { log(`Package ${packageName} exists`); return { status: "found", value: st.packageId }; }
      log(`Creating package ${packageName}`);
      return { status: "created", value: (await FlowTransfer.createPackage({ flowFetch, orgId, name: packageName, description: "Novacura Buddy: IFS access through the Flow IFS connector." })).id };
    });
    const module = await step("module", async () => {
      if (st.module.state !== "missing") { log("Module is up to date"); return { status: "found", value: st.module }; }
      log("Creating the module");
      return { status: "created", value: await ensureModule({ flowFetch, orgId, packageId }) };
    });
    const component = await step("flow", async () => {
      if (!st.component) { log("Creating the flow"); return { status: "created", value: await ensureComponent({ flowFetch, orgId, packageId, module, connector }) }; }
      if (!st.component.committed) {
        log("Flow exists but was never committed, committing it");
        const design = componentDesign({ moduleId: module.assetId, moduleVersionId: module.committedVersionId, connector });
        await commitComponent({ flowFetch, orgId, itemId: st.component.itemId, design });
        return { status: "committed", detail: "existed, was never committed: committed now", value: { ...st.component, design } };
      }
      log("Flow exists");
      return { status: "found", value: st.component };
    });
    let automation = st.automation, deployMode = null; // null | "new" | "uncommitted" | "undeployed"
    await step("automation", async () => {
      if (!automation) {
        log("Creating the automation");
        automation = await createAutomation({ flowFetch, orgId, packageId, component, module });
        deployMode = "new";
        return { status: "created" };
      }
      if (!automation.committed) { deployMode = "uncommitted"; return { status: "found", detail: "existed, but was never committed" }; }
      if (!automation.deployed) { deployMode = "undeployed"; return { status: "found", detail: "exists and is committed, but not deployed to this environment" }; }
      log("Automation exists and is deployed");
      return { status: "found" };
    });
    await step("deploy", async () => {
      if (!deployMode) return { status: "skipped", detail: "The automation was already committed and deployed to this environment, so nothing was done." };
      if (deployMode === "new") {
        log("Committing and deploying to the chosen environment");
        await deployAutomation({ flowFetch, orgId, packageId, automation, component, module, envId });
        return { status: "created" };
      }
      const asset = await (await ok(await flowFetch(`${APP(orgId)}/packages/${packageId}/assets/${component.itemId}`), "Could not read the proxy flow")).json();
      const flowVersionId = asset.mainBranch && asset.mainBranch.latestCommitted && asset.mainBranch.latestCommitted.id;
      if (!flowVersionId) throw new Error("The proxy flow has no committed version to link the automation to.");
      if (deployMode === "uncommitted") {
        log("Automation exists but was never committed, committing and deploying it");
        await deployAutomation({ flowFetch, orgId, packageId, automation: { ...automation, flowVersionId }, component, module, envId });
        return { status: "committed", detail: "committed and deployed now" };
      }
      log("Automation is committed but not deployed to this environment, deploying it");
      await deployCommitted({ flowFetch, orgId, packageId, automation: { ...automation, flowVersionId }, component, module, envId, versionId: automation.committedVersionId });
      return { status: "committed", detail: "deployed to this environment now" };
    });
    const url = await step("webhook", async () => {
      if (st.webhookUrl) return { status: "found", value: st.webhookUrl };
      log("Switching the webhook on");
      await enableWebhook({ flowFetch, orgId, packageId, automationId: automation.automationId, envId });
      return { status: "created", value: await webhookUrl({ flowFetch, orgId, packageId, automationId: automation.automationId, envId }) };
    });
    return { needsUpdate: false, packageId, webhookUrl: url };
  }

  const api = { updateToCurrent, isDeployed, deployCommitted, NAMES, componentDesign, ensureModule, ensureComponent, commitComponent, createAutomation, deployAutomation, enableWebhook, webhookUrl, inspect, run };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof global !== "undefined") global.FlowProxySetup = api;
})(typeof window !== "undefined" ? window : globalThis);
