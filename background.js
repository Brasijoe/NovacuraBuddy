importScripts(
  "lib/credential-crypto.js",
  "lib/projection-filter.js",
  "lib/ifs-instances.js",
  "lib/recorder-capture.js",
  "lib/step-recorder.js",
  "lib/step-pin-store.js",
  "lib/step-recorder-service.js",
  "lib/projection-search.js",
  "lib/flow-connect-rest.js",
  "lib/tracking.js",
  "lib/flow-designer-tab.js",
  "lib/flow-analysis/hub-context.js",
  "lib/module-merge.js",
  "lib/module-batch.js",
  "lib/flow-modules.js",
  "lib/flow-transfer.js",
  "lib/flow-designer-data.js",
  "lib/flow-step-sql.js",
  "lib/flow-commit-chain.js",
  "lib/asset-groups.js",
  "lib/flow-environments.js",
  "lib/flow-token.js",
  "lib/ifs-client.js",
  "lib/ifs-permissions.js",
  "lib/qr-deploy.js",
  "lib/qr-history.js",
  "lib/gh-library.js",
  "lib/qr-library.js",
  "lib/cl-library.js",
  "lib/custom-lu-model.js",
  "lib/lu-permissions.js",
  "lib/custom-lu-data.js",
  "lib/custom-lu-deploy.js",
  "lib/flow-properties-module.js",
  "lib/quickreports-module.js",
  "lib/github-settings.js",
  "lib/qr-service.js",
  "lib/cl-service.js",
  "lib/update-check.js",
  "lib/flow-deps.js",
  "lib/xml-to-json-flat.js",
  "lib/event-triggers.js",
  "lib/flow-documentation.js",
  "lib/permission-check.js",
  "lib/entity-check.js",
  "lib/permission-set-compare.js",
  "lib/module-compare.js",
  "lib/qr-usage.js",
  "lib/connector-labels.js",
  "lib/flow-proxy.js",
  "lib/flow-proxy-module.js",
  "lib/flow-proxy-setup.js",
  "apimodule/api-module-service.js"
);

// Without this, the toolbar icon has no default_popup and MV3 does nothing on click — the panel
// only opens via Chrome's own side-panel menu, which most users won't find unprompted.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

const TRACKING_ENABLED_KEY = "trackingEnabled";
const TRACKED_PROJECTIONS_PREFIX = "tracked:"; // + baseUrl, chrome.storage.session
const UNMATCHED_HOSTS_KEY = "unmatchedHosts";
const DISMISSED_HOSTS_KEY = "dismissedUnmatchedHosts"; // hosts the user dismissed this browser session; never re-raised
const FLOW_TOKEN_PERSIST_KEY = "flowTokenPersist"; // { token, expiresAt }, chrome.storage.session
const DESIGNER_TAB_PERSIST_KEY = "designerTabPersist"; // { tabId, orgId, itemId, packageId, packageResolved }
const LAST_FLOW_ORG_KEY = "lastFlowOrgId"; // chrome.storage.local; outlives the Designer tab being active

const LOG_PREFIX = "[IFS Projection Tracker]";
function log(...args) { console.log(LOG_PREFIX, ...args); }
function logError(...args) { console.error(LOG_PREFIX, ...args); }

const instanceStore = IfsInstances.createIfsInstanceStore({ local: chrome.storage.local, session: chrome.storage.session });
globalThis.__recorderInstanceStore = instanceStore; // RecorderCapture lists instances from the shared store

// One place decides how an IFS call is made. An instance set to "Via Flow" never gets a direct request: its calls to IFS go
// through the Flow endpoint (FlowProxy.createFlowFetch), so every function that calls IFS works on both connection types and none
// has to know which one is used. Calls to any other host (Flow, GitHub, ...) are untouched. Direct instances behave exactly as before.
const nativeFetch = globalThis.fetch.bind(globalThis);
const flowOriginCache = { at: 0, origins: new Map() };
const flowFetchers = new Map();
function resetFlowRouting() { flowOriginCache.at = 0; flowFetchers.clear(); }
async function flowInstanceOfOrigin(origin) {
  if (Date.now() - flowOriginCache.at > 5000) {
    const list = await instanceStore.listInstances();
    flowOriginCache.origins = new Map(list.filter((i) => i.mode === "flow").map((i) => { try { return [new URL(i.baseUrl).origin, i.baseUrl]; } catch { return null; } }).filter(Boolean));
    flowOriginCache.at = Date.now();
  }
  return flowOriginCache.origins.get(origin) || null;
}
function flowFetchFor(baseUrl) {
  if (!flowFetchers.has(baseUrl)) {
    flowFetchers.set(baseUrl, FlowProxy.createFlowFetch({
      getClient: async () => { // the key is read with the master key the user already unlocked in this session
        const proxy = await instanceStore.getFlowProxy(baseUrl, await instanceStore.ensureMasterKey(async () => null));
        if (!proxy || !proxy.url || !proxy.apiKey) throw new Error("This instance is set to Via Flow, but its endpoint or access key is missing. Set it up in Settings > Flow connection.");
        return FlowProxy.createFlowProxyClient({ url: proxy.url, apiKey: proxy.apiKey });
      }
    }));
  }
  return flowFetchers.get(baseUrl);
}
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input && input.url;
  let origin = null;
  try { origin = new URL(url).origin; } catch { /* not an absolute URL: leave it alone */ }
  const flowBase = origin && (await flowInstanceOfOrigin(origin));
  if (!flowBase) return nativeFetch(input, init);
  return flowFetchFor(flowBase)(url, init);
};
const githubSettings = GithubSettings.createGithubSettings(chrome.storage.local);
const qrHistory = QrHistory.createQrHistory(chrome.storage.local);
const qrService = QrService.createQrService({ instanceStore, settings: githubSettings, history: qrHistory, cacheStorage: chrome.storage.local });
const clService = ClService.createClService({ instanceStore, settings: githubSettings, history: qrHistory });

// Update notice: checked when the browser starts, when the extension is installed/reloaded/updated,
// and when the side panel opens if the last attempt is older than UPDATE_CHECK_MAX_AGE_MS (most
// people never restart the browser, so a startup-only check left the banner silent for days). No
// timer. The stored result carries `currentVersion`, so it is ignored once the user has installed
// the update (no lingering banner).
const UPDATE_INFO_KEY = "updateInfo";
const FLOW_DEPS_PREFIX = "flowDeps:"; // + baseUrl, chrome.storage.local: the last dependency scan
const MODULE_COMPARE_PREFIX = "moduleCompare:"; // + orgId|packageId|baseUrl, chrome.storage.local: the last module compare
const MODULE_COMPARE_MARKS_KEY = "moduleCompareMarks"; // { [result key]: { orgId, packageId, baseUrl, scannedAt, flows: flowMarks } }
/** The endpoint address typed by the user, or a plain-words error (never the browser's raw "Invalid URL"). */
function checkedEndpointUrl(value) {
  const url = String(value || "").trim();
  if (!url) throw new Error("Please enter the endpoint address (the webhook URL of the Flow automation, https://run.novacura.com/...).");
  let u; try { u = new URL(url); } catch { throw new Error("The endpoint address is not a web address. Paste the full webhook URL, starting with https://."); }
  if (u.protocol !== "https:") throw new Error("The endpoint address must start with https://.");
  return url;
}
const moduleCompareKey = (m) => `${MODULE_COMPARE_PREFIX}${m.orgId}|${m.packageId || ""}|${IfsInstances.normalizeBaseUrl(m.baseUrl)}`;
const UPDATE_DISMISSED_KEY = "updateDismissed";
const UPDATE_CHECKED_AT_KEY = "updateCheckedAt";
const UPDATE_CHECK_MAX_AGE_MS = 6 * 60 * 60 * 1000;

async function runUpdateCheck() {
  // Every attempt counts towards the throttle, failed ones too, so an offline panel doesn't hammer GitHub.
  await chrome.storage.local.set({ [UPDATE_CHECKED_AT_KEY]: Date.now() });
  const info = await UpdateCheck.checkForUpdate(chrome.runtime.getManifest().version);
  if (info.reason) {
    // Network/HTTP failure: keep whatever we already know (e.g. an available update) instead of overwriting it.
    log("Update check:", info.reason);
    return;
  }
  await chrome.storage.local.set({ [UPDATE_INFO_KEY]: { ...info, checkedAt: Date.now() } });
}

async function runUpdateCheckIfDue() {
  const { [UPDATE_CHECKED_AT_KEY]: lastCheckedAt } = await chrome.storage.local.get(UPDATE_CHECKED_AT_KEY);
  if (UpdateCheck.isCheckDue(lastCheckedAt, Date.now(), UPDATE_CHECK_MAX_AGE_MS)) await runUpdateCheck();
}

async function readUpdateInfo() {
  const { [UPDATE_INFO_KEY]: info } = await chrome.storage.local.get(UPDATE_INFO_KEY);
  return info && info.currentVersion === chrome.runtime.getManifest().version ? info : null;
}

chrome.runtime.onStartup.addListener(() => {
  chrome.storage.local.remove("stepPinSession").catch(() => {}); // "pinned in this browser session" starts over
  runUpdateCheck().catch((e) => logError("Update check failed:", e.message));
});
chrome.runtime.onInstalled.addListener(() => {
  runUpdateCheck().catch((e) => logError("Update check failed:", e.message));
});
const flowToken = FlowToken.createTokenCache(45 * 60 * 1000);
let excludedSet = ProjectionFilter.parseExcludedList(""); // populated once `ready` resolves
let designerTabState = null; // { tabId, orgId, itemId, packageId, packageResolved }

// MV3 kills this service worker after ~30s idle, wiping every top-level `let` above. Both the
// sniffed Connect token and the resolved Designer-tab state are persisted to chrome.storage.session
// (survives worker restarts, not browser restarts) so a restart doesn't make a still-open, still-
// authenticated Designer tab look absent (spec §7a's documented 45-minute window only holds if the
// worker actually lives that long, which it usually doesn't).
async function restorePersistedState() {
  const { [FLOW_TOKEN_PERSIST_KEY]: tokenState } = await chrome.storage.session.get(FLOW_TOKEN_PERSIST_KEY);
  if (tokenState && tokenState.expiresAt > Date.now()) {
    flowToken.set(tokenState.token); // expiry comes from the token's own JWT `exp`, so a restart doesn't extend it
  }
  const { [DESIGNER_TAB_PERSIST_KEY]: tabState } = await chrome.storage.session.get(DESIGNER_TAB_PERSIST_KEY);
  if (tabState) designerTabState = tabState;
}

async function persistFlowToken(token) {
  await chrome.storage.session.set({ [FLOW_TOKEN_PERSIST_KEY]: { token, expiresAt: flowToken.expiresAt() } });
}

async function persistDesignerTabState() {
  await chrome.storage.session.set({ [DESIGNER_TAB_PERSIST_KEY]: designerTabState });
}

let ready;
function init() {
  ready = (async () => {
    const text = await (await fetch(chrome.runtime.getURL("lib/excluded-projections.txt"))).text();
    excludedSet = ProjectionFilter.parseExcludedList(text);
    await restorePersistedState();
    await RecorderCapture.init().catch((e) => logError("Recorder init failed:", e));
    // Without this, a Designer tab already open and idle before the worker starts/restarts stays
    // invisible until its next tabs.onUpdated fires — which a tab that's just sitting there open
    // may never do — leaving Create/Activate stuck disabled for a reason the user can't act on.
    await refreshDesignerTabState();
    log("Ready. Excluded projections:", [...excludedSet].join(", "));
  })();
}
init();

async function isTrackingEnabled() {
  const { [TRACKING_ENABLED_KEY]: enabled = true } = await chrome.storage.local.get(TRACKING_ENABLED_KEY);
  return enabled;
}

async function recordUnmatchedHost(hostname) {
  const { [DISMISSED_HOSTS_KEY]: dismissed = [], [UNMATCHED_HOSTS_KEY]: hosts = [] } = await chrome.storage.session.get([DISMISSED_HOSTS_KEY, UNMATCHED_HOSTS_KEY]);
  if (dismissed.includes(hostname) || hosts.includes(hostname)) return;
  await chrome.storage.session.set({ [UNMATCHED_HOSTS_KEY]: [...hosts, hostname] });
}

// Serializes the read-modify-write of a session-storage tracked list: Aurena fires several .svc
// calls close together, and two overlapping onBeforeRequest handlers reading the same pre-write
// snapshot would otherwise silently drop one hit (or a whole distinct projection) to a last-write-
// wins race. Chaining every upsert through one promise makes each read see the previous write.
let trackingQueue = Promise.resolve();

function enqueueTrackingWrite(fn) {
  trackingQueue = trackingQueue.then(fn, fn);
  return trackingQueue;
}

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    enqueueTrackingWrite(async () => {
      await ready;
      const enabled = await isTrackingEnabled();
      if (!Tracking.shouldTrackUrl(details.url, enabled, excludedSet)) return;

      const hostname = new URL(details.url).hostname;
      const instances = await instanceStore.listInstances();
      const instance = IfsInstances.findInstanceForHost(instances, hostname);
      if (!instance) {
        await recordUnmatchedHost(hostname); // side panel's GET_UNMATCHED_HOSTS surfaces an "add this instance" prompt
        return;
      }

      const projectionName = ProjectionFilter.extractSvcName(details.url);
      const key = TRACKED_PROJECTIONS_PREFIX + instance.baseUrl;
      const { [key]: list = [] } = await chrome.storage.session.get(key);
      const next = Tracking.upsertTrackedProjection(list, projectionName, Date.now());
      if (next.length !== list.length) log("Tracked new projection:", projectionName, "on", instance.baseUrl);
      await chrome.storage.session.set({ [key]: next });
    });
  },
  { urls: ["<all_urls>"] }
);

// Diagnostic only, capped — if token capture stays broken, this is the thing to read: does Chrome
// even deliver an Authorization header to this listener for Connect's own XHR/fetch calls at all,
// or is a header present but under a name/shape extractBearerToken doesn't recognize?
let diagnosticLogsLeft = 8;

chrome.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    const token = FlowToken.extractBearerToken(details.requestHeaders);
    if (token) {
      if (!flowToken.get()) log("Captured a Novacura Flow session token from", details.url);
      flowToken.set(token);
      persistFlowToken(token);
      const fromHub = String(details.initiator || "").startsWith("https://build.novacura.com"); // the Hub page's own calls, not Buddy's
      if (fromHub) faTokenWaiters = faTokenWaiters.filter((w) => (w.old !== token ? (w.resolve(true), false) : true)); // Flow Analysis sign-in (faSignIn)
    } else if (diagnosticLogsLeft > 0 && details.type === "xmlhttprequest") {
      diagnosticLogsLeft--;
      const headerNames = (details.requestHeaders || []).map((h) => h.name);
      log("No Authorization header seen on", details.url, "— headers present:", headerNames.join(", ") || "(none)");
    }
    return {};
  },
  { urls: ["https://build.novacura.com/*"] },
  ["requestHeaders", "extraHeaders"]
);

// Scoped to the active tab of the focused window, not "any tab anywhere with a Designer URL" —
// otherwise Create/Activate stayed enabled forever once a Designer tab existed, even after
// switching away to a completely different tab, which is confusing: the buttons act on whichever
// tab is actually in front of the user right now.
async function refreshDesignerTabState() {
  // Only normal browser windows count: focusing a DevTools window (e.g. this worker's console),
  // a popup, or leaving the browser must not make the Designer tab look closed.
  let activeTab = null;
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
    [activeTab] = await chrome.tabs.query({ active: true, windowId: win.id });
  } catch {
    activeTab = null; // no normal window open at all
  }
  const parsed = activeTab && FlowDesignerTab.parseDesignerTabUrl(activeTab.url);
  if (!parsed) {
    if (designerTabState) log("Active tab is no longer a Designer tab — disabling Create/Activate.");
    designerTabState = null;
    await persistDesignerTabState();
    return;
  }
  const samePlace = designerTabState && designerTabState.orgId === parsed.orgId && designerTabState.itemId === parsed.itemId;
  if (!samePlace) log("Active Designer tab:", parsed);
  // Keep the already-resolved packageId when it's still the same org+item — this cache is spec
  // §7's whole point ("a one-time cost per Designer tab, not per action"); re-deriving it on every
  // tab-state refresh (which fires often while just browsing) would defeat it.
  // `packageResolved` is separate from `packageId` because null is a real answer: a global flow.
  if (!samePlace) await chrome.storage.local.set({ [LAST_FLOW_ORG_KEY]: parsed.orgId });
  designerTabState = {
    tabId: activeTab.id,
    orgId: parsed.orgId,
    itemId: parsed.itemId,
    versionId: ((/\/versions\/([^/?#]+)/.exec(String(activeTab.url || ""))) || [])[1] || null, // an older version open in the Designer
    packageId: samePlace ? designerTabState.packageId : null,
    packageResolved: samePlace ? !!designerTabState.packageResolved : false
  };
  await persistDesignerTabState();
}

/* Buddy can be opened on any site (its features also read API and metadata pages on other hosts). As in the Flow Analysis
   extension, the side panel is per tab: it shows only in the tab where it was opened with the toolbar button, Chrome hides it
   on the other tabs and shows it again, as it was, when the user comes back to that tab. */
function enablePanelForTab(tab) {
  if (!tab || tab.id == null || tab.id < 0) return;
  chrome.sidePanel.setOptions({ tabId: tab.id, path: "sidepanel.html", enabled: true }).catch(() => {});
}
chrome.tabs.onUpdated.addListener((id, change, tab) => enablePanelForTab(tab));
chrome.tabs.onCreated.addListener(enablePanelForTab);
chrome.tabs.onActivated.addListener(({ tabId }) => chrome.tabs.get(tabId).then(enablePanelForTab, () => {}));
chrome.sidePanel.setOptions({ enabled: false }).catch(() => {}); // no window-wide panel: each tab has its own
chrome.tabs.query({}).then((tabs) => tabs.forEach(enablePanelForTab), () => {});

chrome.tabs.onActivated.addListener(() => refreshDesignerTabState());
chrome.tabs.onUpdated.addListener(() => refreshDesignerTabState());
chrome.tabs.onRemoved.addListener(() => refreshDesignerTabState());
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) refreshDesignerTabState();
});

/* Flow Analysis: one read-only proxy for the side panel. Only GETs, plus the two lookups that are POSTs but only read
   (versions/batch and deploymentoverview). Never anything that saves, commits, deploys or deletes. */
const FA_READ_POST = /\/(?:version\/api\/v2\/organization\/[^/]+\/versions\/batch|application\/api\/v2\/organisations\/[^/]+\/packages\/[^/]+\/deploymentoverview)$/;
/* A portal page's content is on the board service (api.novacura.com), read per environment, GET only. */
const FA_BOARD = /^\/board\/api\/v3\/organizations\/([\w-]+)\/environments\/([\w-]+)\/pages\/[\w-]+\/content$/;
async function faBoard(token, p) {
  const [, orgId, envId] = FA_BOARD.exec(p);
  const res = await fetch("https://api.novacura.com" + p, { headers: { Authorization: `Bearer ${token}`, "X-Origin": "FlowApplication", "X-OrgId": orgId, "X-EnvId": envId, "X-Schema-Revision": "6", Accept: "application/json" } });
  if (res.ok) return { ok: true, status: res.status, body: await res.json() };
  // A 401 here is not an expired Flow sign-in (the Flow calls tell that), so it must not drop the token or reload the Hub tab.
  return { ok: false, status: res.status === 401 ? 403 : res.status, error: `HTTP ${res.status} for ${p}` };
}
async function faHub({ path, text, json }) {
  const token = flowToken.get();
  if (!token) return { ok: false, status: 401, error: "No Novacura Flow session found yet — open or interact with a Flow tab (build.novacura.com) first." };
  const p = String(path || "");
  if (FA_BOARD.test(p) && json === undefined) return faBoard(token, p);
  if (!p.startsWith("/admin/") || p.includes("..") || /[\s\\]/.test(p)) return { ok: false, status: 0, error: "Flow Analysis only reads from the Flow admin API." };
  const post = json !== undefined;
  if (post && !FA_READ_POST.test(p.split("?")[0])) return { ok: false, status: 0, error: "Flow Analysis only makes read-only calls." };
  const headers = { Authorization: `Bearer ${token}`, "X-Origin": "FlowApplication", Accept: text ? "*/*" : "application/json" };
  const res = await fetch(FlowConnectRest.FLOW_CONNECT_BASE_URL + p, post ? { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(json) } : { headers });
  if (res.status === 401) flowToken.clear();
  if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status} for ${p}` };
  return { ok: true, status: res.status, body: text ? await res.text() : await res.json() };
}

/* Flow Analysis sign-in, as in the extension (lib/signin.js): without a valid Flow token (or force, after a 401) the active
   Hub tab is reloaded, so the Hub makes its own API calls again and the token is picked up from them. Waits up to 30 s. */
let faTokenWaiters = [];
async function faSignIn({ force }) {
  if (!force && flowToken.get()) return { ok: true };
  let tab = null;
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
    [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
  } catch { tab = null; }
  if (!tab || !hubContext(tab.url || "")) return { ok: !!flowToken.get() };
  const fresh = new Promise((resolve) => {
    const w = { old: flowToken.get(), resolve };
    faTokenWaiters.push(w);
    setTimeout(() => { faTokenWaiters = faTokenWaiters.filter((x) => x !== w); resolve(false); }, 30000);
  });
  await chrome.tabs.reload(tab.id);
  return { ok: await fresh };
}

function boundFlowFetch() {
  const token = flowToken.get();
  if (!token) throw new Error("No Novacura Flow session found yet — open or interact with the Designer tab first.");
  return (path, options) => FlowConnectRest.flowFetch(token, path, options);
}

// Resolves packageId against a specific, already-captured tab snapshot — never the live mutable
// `designerTabState` — so a navigation mid-await can't turn a later property read into a raw
// TypeError. Still updates the live state's cache opportunistically when it's still the same tab.
async function resolvePackageIdFor(tab) {
  if (tab.packageResolved) return tab.packageId;
  log("Resolving packageId for orgId=", tab.orgId, "itemId=", tab.itemId, "from the Designer's packageInfo...");
  const packageId = await FlowDesignerTab.resolvePackageId({ flowFetch: boundFlowFetch(), orgId: tab.orgId, itemId: tab.itemId });
  log(packageId ? `Resolved packageId = ${packageId}` : "Open flow is not in a package — using global assets (App Library).");
  tab.packageId = packageId;
  tab.packageResolved = true;
  if (designerTabState && designerTabState.orgId === tab.orgId && designerTabState.itemId === tab.itemId) {
    designerTabState.packageId = packageId;
    designerTabState.packageResolved = true;
    await persistDesignerTabState();
  }
  return packageId;
}

function captureDesignerTab() {
  if (!designerTabState) throw new Error("No Flow Designer tab is open.");
  return { ...designerTabState };
}

function requireProjectionName(projectionName, action) {
  if (typeof projectionName !== "string" || !projectionName.trim()) {
    throw new Error(`${action}: no projection/module name was given — nothing was changed.`);
  }
}

async function handleCreateModule({ baseUrl, projectionName, masterPassword }) {
  requireProjectionName(projectionName, "Create module");
  log("CREATE_MODULE start:", projectionName, "against", baseUrl);
  const tab = captureDesignerTab();
  const packageId = await resolvePackageIdFor(tab);
  const flowFetch = boundFlowFetch();
  const masterKey = await instanceStore.ensureMasterKey(IfsInstances.createOneShotPrompt(masterPassword));
  const ifsToken = await instanceStore.getIfsAuthToken(baseUrl, masterKey);
  log("Got an IFS auth token, fetching $metadata + OpenAPI for", projectionName, "...");

  const inputs = await ProjectionSearch.fetchProjectionCodegenInputs(baseUrl, ifsToken, projectionName);
  log("Codegen inputs ready (csdl", inputs.csdl.length, "bytes, openApiJson", inputs.openApiJson.length, "bytes) — calling Connect's code-gen API...");
  const code = await FlowModules.generateModuleCode({
    flowFetch, csdlXml: inputs.csdl, openApiJson: inputs.openApiJson,
    codeGenSubPath: inputs.codeGenSubPath, importSourcePath: inputs.projectionSubPath, withBatch: true
  });
  log("Generated FlowScript source (", code.length, "bytes) — finding or creating the module asset...");
  // IFS's own spelling of the name (callers may pass any case, e.g. QuickReport<id> from Quick Reports).
  const existingAsset = await FlowModules.findExistingModule({ flowFetch, orgId: tab.orgId, packageId, projectionName: inputs.projectionName });
  const asset = existingAsset || await FlowModules.createModuleAsset({ flowFetch, orgId: tab.orgId, packageId, projectionName: inputs.projectionName });
  log("Module asset id =", asset.id, "— committing module code...");
  const { branch: newBranch, report: mergeReport } = await FlowModules.commitMergedModuleCode({ flowFetch, orgId: tab.orgId, packageId, assetId: asset.id, flowScriptCode: code, isNew: !existingAsset });
  log("CREATE_MODULE done: assetId=", asset.id, "headVersionId=", newBranch.headVersionId, mergeReport ? ModuleMerge.describeReport(mergeReport) : "");
  return { assetId: asset.id, headVersionId: newBranch.headVersionId, projectionName: asset.name || inputs.projectionName, mergeReport };
}

/** CL_FLOW_PROPERTIES_MODULE: one org-level FlowProperties module (outside any package) with the
 *  readable Set of each given Custom LU, generated by Flow's code generator per LU projection. */
async function flowPropertiesContext() {
  // Only the org matters (the module is not added to any flow), so this also works from the editor page.
  const { [LAST_FLOW_ORG_KEY]: orgId } = await chrome.storage.local.get(LAST_FLOW_ORG_KEY);
  if (!orgId) throw new Error("FlowProperties: open a Flow Designer tab once, so NovacuraBuddy knows your Flow organisation. Nothing was deployed.");
  return { orgId, flowFetch: boundFlowFetch() };
}

/** CL_FLOW_PROPERTIES_PREFLIGHT: before anything is deployed, prove Flow answers (real round trip)
 *  and that an existing FlowProperties module is ours to change. */
async function handleFlowPropertiesPreflight({ moduleName: requested } = {}) {
  const { orgId, flowFetch } = await flowPropertiesContext();
  const moduleName = requested || FlowPropertiesModule.MODULE_NAME;
  try {
    const asset = await FlowModules.findExistingModule({ flowFetch, orgId, packageId: null, projectionName: moduleName });
    // Only the default FlowProperties module must be ours; a module the user picked may be hand-made (blocks are appended).
    if (asset && !requested) FlowPropertiesModule.assertOurs(await FlowModules.getModuleSource({ flowFetch, orgId, packageId: null, assetId: asset.id }));
  } catch (err) {
    if (/not made by NovacuraBuddy/.test(err.message)) throw err;
    throw Object.assign(new Error(`FlowProperties: Flow is not reachable — open the Flow Designer and sign in, then try again. Nothing was deployed. (${err.message})`), { service: err.service, status: err.status });
  }
}

/** The last committed version's source of a module, or null when the head is the committed one. */
async function readCommittedModuleSource(flowFetch, orgId, assetId) {
  const info = await FlowModules.getModuleAsset({ flowFetch, orgId, packageId: null, assetId });
  const head = info.mainBranch && info.mainBranch.headVersionId;
  const designer = await FlowDesignerTab.getDesignerData({ flowFetch, orgId, itemId: assetId });
  const committedId = designer && designer.lastCommittedVersionId;
  if (!committedId || committedId === head) return null;
  return FlowTransfer.readModuleSource({ flowFetch, orgId, assetId, versionId: committedId });
}

/** CL_FLOW_PROPERTIES_LOAD: whether the org's FlowProperties module exists (probe) and the Custom LUs it holds,
 *  for the LU editor's "Load Flow Properties". The head's source plus any block only the committed version has. */
async function handleFlowPropertiesLoad({ probe, prefix }) {
  const { orgId, flowFetch } = await flowPropertiesContext();
  const asset = await FlowModules.findExistingModule({ flowFetch, orgId, packageId: null, projectionName: FlowPropertiesModule.MODULE_NAME });
  if (!asset) return { exists: false, lus: [] };
  if (probe) return { exists: true, lus: [] };
  const head = await FlowModules.getModuleSource({ flowFetch, orgId, packageId: null, assetId: asset.id });
  let committed = null;
  try { committed = await readCommittedModuleSource(flowFetch, orgId, asset.id); } catch (e) { /* head only */ }
  const { source } = FlowPropertiesModule.recoverFromCommitted(head, committed);
  return { exists: true, lus: FlowPropertiesModule.luDefinitionsFromModule(source, { prefix }) };
}

async function handleFlowPropertiesModule({ baseUrl, luNames, masterPassword, moduleName: requested }) {
  const { orgId, flowFetch } = await flowPropertiesContext();
  const tab = { orgId };
  const masterKey = await instanceStore.ensureMasterKey(IfsInstances.createOneShotPrompt(masterPassword));
  const ifsToken = await instanceStore.getIfsAuthToken(baseUrl, masterKey);
  const moduleName = requested || FlowPropertiesModule.MODULE_NAME;
  log("FLOW_PROPERTIES_MODULE start:", luNames, "org", tab.orgId);
  return FlowPropertiesModule.updateFlowPropertiesModule({
    luNames: luNames || [],
    allowForeign: !!requested,
    generate: async (lu) => {
      const projection = CustomLuModel.projectionName(lu);
      const inputs = await ProjectionSearch.fetchProjectionCodegenInputs(baseUrl, ifsToken, projection);
      const code = await FlowModules.generateModuleCode({
        flowFetch, csdlXml: inputs.csdl, openApiJson: inputs.openApiJson,
        codeGenSubPath: inputs.codeGenSubPath, importSourcePath: inputs.projectionSubPath
      });
      return { code, setName: `${CustomLuModel.entityName(lu)}Set` };
    },
    readExisting: async () => {
      const asset = await FlowModules.findExistingModule({ flowFetch, orgId: tab.orgId, packageId: null, projectionName: moduleName });
      if (!asset) return null;
      return { asset, source: await FlowModules.getModuleSource({ flowFetch, orgId: tab.orgId, packageId: null, assetId: asset.id }) };
    },
    // The head version can read back empty or stale; the last committed version is the safety net for LUs imported earlier.
    readCommitted: (asset) => readCommittedModuleSource(flowFetch, tab.orgId, asset.id),
    commit: async (source, existingAsset) => {
      const asset = existingAsset || await FlowModules.createModuleAsset({ flowFetch, orgId: tab.orgId, packageId: null, projectionName: moduleName });
      await FlowModules.commitModuleCode({ flowFetch, orgId: tab.orgId, packageId: null, assetId: asset.id, flowScriptCode: source });
      log("FLOW_PROPERTIES_MODULE committed, assetId=", asset.id);
      return asset;
    },
    now: () => new Date().toISOString().slice(0, 19).replace("T", " ")
  });
}

/** QR_PROJECTION_MODULE: the org-level "QuickReports" module (top level, no package) generated from the
 *  instance's QuickReports projection. usedIds (from the usage scan of the org's flows) keeps just the
 *  Quick Reports that flows actually call; without force, a module that would lose reports is not written. */
async function handleQuickReportsModule({ baseUrl, usedIds, force, masterPassword }) {
  const { orgId, flowFetch } = await flowPropertiesContext();
  const masterKey = await instanceStore.ensureMasterKey(IfsInstances.createOneShotPrompt(masterPassword));
  const ifsToken = await instanceStore.getIfsAuthToken(baseUrl, masterKey);
  const moduleName = QuickReportsModule.MODULE_NAME;
  const deployedIds = Array.isArray(usedIds) ? usedIds.map(String) : null;
  log("QR_PROJECTION_MODULE start: org", orgId, "onlyUsed", !!deployedIds, "used", deployedIds && deployedIds.length);
  return QuickReportsModule.updateQuickReportsModule({
    deployedIds,
    force: !!force,
    generate: async () => {
      const inputs = await ProjectionSearch.fetchProjectionCodegenInputs(baseUrl, ifsToken, QuickReportsModule.PROJECTION_NAME);
      const code = await FlowModules.generateModuleCode({
        flowFetch, csdlXml: inputs.csdl, openApiJson: inputs.openApiJson,
        codeGenSubPath: inputs.codeGenSubPath, importSourcePath: inputs.projectionSubPath
      });
      return code;
    },
    readExisting: async () => {
      const asset = await FlowModules.findExistingModule({ flowFetch, orgId, packageId: null, projectionName: moduleName });
      if (!asset) return null;
      return { asset, source: await FlowModules.getModuleSource({ flowFetch, orgId, packageId: null, assetId: asset.id }) };
    },
    commit: async (code, existingAsset) => {
      const asset = existingAsset || await FlowModules.createModuleAsset({ flowFetch, orgId, packageId: null, projectionName: moduleName });
      await FlowModules.commitModuleCode({ flowFetch, orgId, packageId: null, assetId: asset.id, flowScriptCode: code });
      log("QR_PROJECTION_MODULE committed, assetId=", asset.id);
      return asset;
    }
  });
}

async function handleActivateModule({ assetId, headVersionId, projectionName }) {
  requireProjectionName(projectionName, "Activate module"); // it becomes the module-added event's name
  log("ACTIVATE_MODULE start: assetId=", assetId, "headVersionId=", headVersionId);
  const tab = captureDesignerTab();
  await FlowDesignerTab.activateModule({ flowFetch: boundFlowFetch(), orgId: tab.orgId, itemId: tab.itemId, assetId, headVersionId, moduleName: projectionName });
  log("ACTIVATE_MODULE done — refreshing the Designer so the module shows up...");
  return refreshDesignerTab(tab);
}

async function handleDeactivateModule({ assetId }) {
  log("DEACTIVATE_MODULE start: assetId=", assetId);
  const tab = captureDesignerTab();
  await FlowDesignerTab.deactivateModule({ flowFetch: boundFlowFetch(), orgId: tab.orgId, itemId: tab.itemId, assetId });
  log("DEACTIVATE_MODULE done — refreshing the Designer so the module disappears...");
  return refreshDesignerTab(tab);
}

/** After any module save: let the Designer reload itself so it shows the change (and holds the
 *  new etag for its own next save). */
async function refreshDesignerTab(tab) {
  try {
    const response = await chrome.tabs.sendMessage(tab.tabId, { type: "CLICK_REFRESH" });
    if (response && response.clicked) {
      log("Clicked the Designer's own reload button.");
      return { refreshed: true };
    }
    log("Designer reload button not usable (", (response && response.reason) || "no response", ") — reloading the tab instead.");
  } catch (e) {
    log("Designer content script not reachable (", e.message, ") — reloading the tab instead.");
  }
  // Fallback: a full tab reload. Safe here: our save already went through with the Designer's
  // own lock, so its next save would have hit a 412 without a reload anyway.
  try {
    await chrome.tabs.reload(tab.tabId);
    return { refreshed: true };
  } catch (e) {
    log("Tab reload failed:", e.message);
    return { refreshed: false };
  }
}

/** Import/Export tab: the target an import/copy starts on — the package of another open Designer tab
 *  (most recently used first; the user's own login and package, nothing to ask), else the active
 *  Designer tab's own. */
async function handleFlowDefaultTarget({ excludeItemId }) {
  const flowFetch = boundFlowFetch();
  const tabs = await chrome.tabs.query({ url: "https://build.novacura.com/admin/design/designer/*" });
  const candidates = tabs
    .map((t) => ({ tab: t, parsed: FlowDesignerTab.parseDesignerTabUrl(t.url) }))
    .filter((c) => c.parsed)
    .sort((a, b) => (b.tab.lastAccessed || 0) - (a.tab.lastAccessed || 0));
  const other = candidates.find((c) => c.parsed.itemId !== excludeItemId);
  const pick = other || candidates[0];
  if (!pick) {
    const { [LAST_FLOW_ORG_KEY]: orgId } = await chrome.storage.local.get(LAST_FLOW_ORG_KEY);
    return orgId ? { orgId, packageId: null, fromOtherTab: false, tabTitle: "" } : null;
  }
  const packageId = await FlowDesignerTab.resolvePackageId({ flowFetch, orgId: pick.parsed.orgId, itemId: pick.parsed.itemId });
  return { orgId: pick.parsed.orgId, packageId, fromOtherTab: !!other, tabTitle: pick.tab.title || "" };
}

/** After an import that changed the flow open in the active Designer tab, reload it there. */
async function refreshIfOpen(orgId, itemIds) {
  if (designerTabState && designerTabState.orgId === orgId && itemIds.includes(designerTabState.itemId)) {
    await refreshDesignerTab({ ...designerTabState });
  }
}

/** Packages, assets and automations of the open Flow organisation, for matching IFS callers to
 *  flows and grouping per package (read-only). */
async function buildFlowIndex(orgId) {
  if (!orgId || !flowToken.get()) throw new Error("Open a flow in the Flow Designer tab first: grouping per package reads the packages from Flow.");
  const scan = await assetScan(orgId);
  // keys: the short values an asset carries (ids, keys, branch ids) — one of them may be the
  // flow key at the end of a run.novacura.com URL.
  const shortValues = (o) => Object.values(o || {}).filter((v) => typeof v === "string" && v.length <= 64);
  const assets = scan.assets.map(({ id, name, type, packageId, packageName, mainBranch }) =>
    ({ id, name, type, packageId, packageName, keys: [...shortValues(mainBranch)] }));
  // Automations, apps and pages are products, listed per package (GET only). The key at the end
  // of a run.novacura.com URL is matched against them first; one failing package is skipped.
  const flowFetch = boundFlowFetch();
  const products = [];
  for (const pkg of scan.packages) {
    try {
      const res = await flowFetch(`/admin/application/api/v2/organisations/${orgId}/packages/${pkg.id}/products`);
      if (!res.ok) continue;
      for (const p of (await res.json()) || []) {
        const ext = (p.extensionProperties || []).map((e) => e && e.value);
        products.push({ id: p.id, name: p.name, type: p.type, packageId: pkg.id, packageName: pkg.name,
          // The flow it runs: the asset it uses directly (live list call, 2026-10-23: no assetDto there).
          assetId: p.assetDto ? p.assetDto.assetId : ((((p.mainBranch || {}).versionInfo || {}).assets || []).find((u) => !u.usedIndirectly) || {}).assetId || null, keys: [...shortValues(p.mainBranch), ...ext.filter((v) => typeof v === "string" && v.length <= 64)] });
      }
    } catch (e) {
      log("FD_FLOW_INDEX: products of", pkg.name, "failed:", e.message);
    }
  }
  // The exact webhook URL of every automation (from its settings, per environment): the sure way to tell which
  // automation a run.novacura.com URL belongs to. Failure only costs this exact match.
  let webhooks = [];
  const webhookInfo = { checked: 0, failures: [] };
  try {
    const environments = await FlowEnvironments.listEnvironments({ flowFetch, orgId });
    const r = await EventTriggers.listAutomations({ flowFetch, orgId, packages: scan.packages, environments });
    webhooks = r.webhooks;
    webhookInfo.checked = r.checked;
    webhookInfo.failures = r.failures;
  } catch (e) {
    log("FD_FLOW_INDEX: webhook settings failed:", e.message);
    webhookInfo.failures = [e.message];
  }
  return { orgId, packages: scan.packages.map(({ id, name }) => ({ id, name })), assets, products, webhooks, webhookInfo };
}


/** Runs in the Designer page itself (MAIN world), read-only: what drawing library, globals and
 *  Angular component state the canvas comes with, so the Module Compare marks can be placed on
 *  the canvas. Returns text for the "Copy page info" diagnostics. */
function designerPageProbe() {
  const out = [];
  const keysOf = (o, n = 40) => { try { return Object.keys(o).slice(0, n); } catch { return []; } };
  const describe = (o, depth) => {
    const parts = [];
    for (const k of keysOf(o, 60)) {
      let v; try { v = o[k]; } catch { continue; }
      const t = typeof v;
      if (t === "number" || t === "boolean") parts.push(`${k}=${v}`);
      else if (t === "string") parts.push(`${k}="${v.slice(0, 40)}"`);
      else if (t === "function") continue;
      else if (v && t === "object") parts.push(depth > 0 ? `${k}:{${describe(v, depth - 1)}}` : `${k}:${Array.isArray(v) ? `[${v.length}]` : (v.constructor && v.constructor.name) || "obj"}`);
    }
    return parts.join(", ");
  };
  try {
    const frame = document.createElement("iframe");
    frame.style.display = "none";
    document.body.appendChild(frame);
    const clean = new Set(Object.keys(frame.contentWindow));
    frame.remove();
    const extra = Object.keys(window).filter((k) => !clean.has(k));
    out.push(`globals: ${extra.slice(0, 60).join(" ")}`);
    for (const lib of ["Konva", "PIXI", "fabric", "go", "createjs", "paper", "joint", "mxGraph", "ng", "Zone"]) if (window[lib]) out.push(`lib ${lib}: ${typeof window[lib]}`);
  } catch (e) { out.push(`globals: ${e.message}`); }
  const canvas = document.querySelector("canvas");
  if (canvas) {
    const r = canvas.getBoundingClientRect();
    out.push(`canvas ${canvas.width}x${canvas.height} css ${Math.round(r.width)}x${Math.round(r.height)} at ${Math.round(r.left)},${Math.round(r.top)} dpr ${devicePixelRatio} style.transform "${canvas.style.transform}"`);
    out.push(`canvas own props: ${Object.getOwnPropertyNames(canvas).join(" ")}`);
    out.push(`canvas parent: ${canvas.parentElement && canvas.parentElement.tagName.toLowerCase()} props ${Object.getOwnPropertyNames(canvas.parentElement || {}).join(" ")}`);
  }
  for (const tag of ["app-designer-plane", "app-designer", "app-zoom-toolbar"]) {
    const el = document.querySelector(tag);
    if (!el) continue;
    out.push(`${tag} own props: ${Object.getOwnPropertyNames(el).join(" ")} ngContext ${typeof el.__ngContext__} ${typeof el.__ngContext__ === "number" ? el.__ngContext__ : ""}`);
    out.push(`${tag} text: "${(el.innerText || "").replace(/\s+/g, " ").slice(0, 80)}"`);
    try {
      if (window.ng && window.ng.getComponent) out.push(`${tag} component: ${describe(window.ng.getComponent(el), 1)}`);
      else if (Array.isArray(el.__ngContext__)) {
        const comp = el.__ngContext__.find((x) => x && typeof x === "object" && !Array.isArray(x) && x.constructor && x.constructor.name && x.constructor.name !== "Object");
        if (comp) out.push(`${tag} component (${comp.constructor.name}): ${describe(comp, 1)}`);
      }
    } catch (e) { out.push(`${tag} component: ${e.message}`); }
  }
  return out.join("\n");
}

/** One scan of an organisation's assets is kept for a minute and shared by the tabs that need
 *  it (Commit Dependencies, Flow Dependencies, ...). Writes drop it. */
const assetScans = new Map(); // orgId -> { at, promise }
function assetScan(orgId, force) {
  const hit = assetScans.get(orgId);
  if (!force && hit && Date.now() - hit.at < 60000) return hit.promise;
  const promise = FlowDesignerData.scan({ flowFetch: boundFlowFetch(), orgId });
  assetScans.set(orgId, { at: Date.now(), promise });
  promise.catch(() => assetScans.delete(orgId));
  return promise;
}
const assetScanDone = (orgId) => assetScans.delete(orgId);

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      // A restarted worker must finish restoring the persisted Connect token and Designer tab
      // before answering — otherwise the panel's first poll after every restart saw neither.
      await ready;
      if (StepRecService.isStepRecMessage(message.type)) {
        sendResponse(await StepRecService.handle(message, _sender));
        return;
      }
      if (RecorderCapture.isRecorderMessage(message.type)) {
        // The recorder answers these itself; this router must not answer them too (the old
        // default branch replied "Unknown message type", racing the recorder's real reply).
        // The listener already returns true, so the async reply is allowed.
        RecorderCapture.handleMessage(message, (response) => {
          if (message.type === "STOP_RECORDING" && response && response.unmatchedHosts) {
            response.unmatchedHosts.forEach((host) => enqueueTrackingWrite(() => recordUnmatchedHost(host)));
          }
          sendResponse(response);
        });
        return;
      }
      const { masterPassword, fields, token, accessKey: _accessKey, apiKey: _apiKey, report, code, result: _result, ...safeMessage } = message;
      log("Message:", message.type, fields ? { ...safeMessage, fields: { ...fields, secretPayload: "[redacted]" } } : safeMessage, report ? { report: report.id } : "");
      const masterKey = () => instanceStore.ensureMasterKey(IfsInstances.createOneShotPrompt(message.masterPassword));
      switch (message.type) {
        // The Traffic Explorer's token comes from IFS Buddy's own capture (recorder-capture.js),
        // unchanged; the Tracker keeps using its webRequest-sniffed flowToken.
        case "GET_FLOW_TOKEN":
          return sendResponse({ ok: true, token: await RecorderCapture.captureFlowAuthToken() });
        case "CLEAR_FLOW_TOKEN":
          await chrome.storage.session.remove("flowAuthToken");
          return sendResponse({ ok: true });
        case "LIST_INSTANCES":
          return sendResponse({ ok: true, instances: await instanceStore.listInstances() });
        case "GET_LOCK_STATUS":
          return sendResponse({ ok: true, ...(await instanceStore.getLockStatus()) });
        case "RESET_MASTER_PASSWORD": // forgotten password: clears the check and the saved secrets, keeps the installation list
          await instanceStore.resetMasterPassword();
          await githubSettings.clearToken();
          log("RESET_MASTER_PASSWORD: password check and saved secrets cleared");
          return sendResponse({ ok: true });
        case "UNLOCK":
          await instanceStore.ensureMasterKey(IfsInstances.createOneShotPrompt(message.masterPassword));
          return sendResponse({ ok: true });
        case "SAVE_INSTANCE": {
          // The host permission must already be granted by the time this runs — sidepanel.js
          // requests it from the submit handler's own user gesture, since chrome.permissions.request()
          // rejects with "must be called during a user gesture" when called from a service worker's
          // onMessage handler (no gesture context survives the messaging hop). This only verifies.
          const origin = new URL(message.baseUrl).origin + "/*";
          const granted = await chrome.permissions.contains({ origins: [origin] });
          if (!granted) return sendResponse({ ok: false, error: `Permission for ${origin} was not granted — tracking for this instance won't work.` });
          const savedKey = await instanceStore.saveInstance(message.baseUrl, message.fields, await instanceStore.ensureMasterKey(IfsInstances.createOneShotPrompt(message.masterPassword)));
          // The instance now exists, so its "not set up yet" notice is obsolete.
          const savedHost = new URL(savedKey || message.baseUrl).hostname;
          await enqueueTrackingWrite(async () => {
            const { [UNMATCHED_HOSTS_KEY]: pending = [] } = await chrome.storage.session.get(UNMATCHED_HOSTS_KEY);
            await chrome.storage.session.set({ [UNMATCHED_HOSTS_KEY]: pending.filter((h) => h !== savedHost) });
          });
          return sendResponse({ ok: true });
        }
        case "UPDATE_INSTANCE": {
          const origin = new URL(message.baseUrl).origin + "/*";
          if (!(await chrome.permissions.contains({ origins: [origin] }))) return sendResponse({ ok: false, error: `Permission for ${origin} was not granted — tracking for this instance won't work.` });
          await instanceStore.updateInstance(message.oldBaseUrl, message.baseUrl, message.fields, await instanceStore.ensureMasterKey(IfsInstances.createOneShotPrompt(message.masterPassword)));
          return sendResponse({ ok: true });
        }
        case "TEST_INSTANCE": {
          const masterKey = await instanceStore.ensureMasterKey(IfsInstances.createOneShotPrompt(message.masterPassword));
          instanceStore.clearIfsAuthToken(message.baseUrl); // always a real round-trip, never the cache
          await instanceStore.getIfsAuthToken(message.baseUrl, masterKey);
          return sendResponse({ ok: true });
        }
        case "FP_SAVE_INSTANCE": // an instance reached only through the Flow endpoint: no IFS credentials
          await instanceStore.saveFlowInstance(message.baseUrl, message.name);
          return sendResponse({ ok: true });
        case "FP_SET_CONNECTION": {
          const key = message.apiKey ? await masterKey() : null;
          await instanceStore.setConnection(message.baseUrl, { mode: message.mode, flowProxy: message.url ? { ...(message.flowProxyMeta || {}), url: String(message.url).trim() } : undefined, apiKey: message.apiKey }, key);
          resetFlowRouting();
          return sendResponse({ ok: true });
        }
        case "FP_ADD_FLOW_INSTANCE": { // name + endpoint + key only: the IFS address comes from the endpoint's own answer
          const url = checkedEndpointUrl(message.url);
          if (!String(message.apiKey || "").trim()) throw new Error("Please enter the access key.");
          const client = FlowProxy.createFlowProxyClient({ url, apiKey: message.apiKey });
          const r = await client.callJson("ifs.version", {});
          const origin = FlowProxy.ifsOriginOf(r);
          if (!origin) throw new Error("The endpoint answered, but its answer does not say which IFS it reached, so no instance was created. Please update the NbIfsProxy module in Flow.");
          const key = await masterKey();
          const existing = (await instanceStore.listInstances()).find((x) => IfsInstances.normalizeBaseUrl(x.baseUrl) === IfsInstances.normalizeBaseUrl(origin));
          if (existing && !message.attachToExisting) { // nothing saved: the caller offers to add the Flow connection to that instance
            return sendResponse({ ok: true, needsChoice: true, existingName: existing.name, baseUrl: IfsInstances.normalizeBaseUrl(existing.baseUrl), ifsOrigin: origin });
          }
          if (existing) await instanceStore.setConnection(existing.baseUrl, { mode: message.mode === "direct" ? "direct" : "flow", flowProxy: { ...(message.flowProxyMeta || {}), url }, apiKey: message.apiKey }, key);
          else {
            await instanceStore.saveFlowInstance(origin, message.name);
            await instanceStore.setConnection(origin, { mode: "flow", flowProxy: { ...(message.flowProxyMeta || {}), url }, apiKey: message.apiKey }, key);
          }
          resetFlowRouting();
          return sendResponse({ ok: true, baseUrl: IfsInstances.normalizeBaseUrl(origin), ifsOrigin: origin, attached: !!existing, name: existing ? existing.name : message.name });
        }
        case "FP_PROBE": { // before anything is saved: which IFS does this endpoint reach? (address from the answer's @odata.context)
          const client = FlowProxy.createFlowProxyClient({ url: checkedEndpointUrl(message.url), apiKey: message.apiKey });
          const started = Date.now();
          const r = await client.callJson("ifs.version", {});
          const row = (r.value && r.value[0]) || r;
          return sendResponse({ ok: true, ms: Date.now() - started, ifsOrigin: FlowProxy.ifsOriginOf(r), featureUpdate: row.FeatureUpdate || row.FEATURE_UPDATE || null, serviceUpdate: row.ServiceUpdate || row.SERVICE_UPDATE || null });
        }
        case "FP_TEST": { // one real call through the endpoint: the IFS version (Buddy never touches IFS itself)
          const proxy = await instanceStore.getFlowProxy(message.baseUrl, await masterKey());
          const client = FlowProxy.createFlowProxyClient({ url: proxy.url, apiKey: proxy.apiKey });
          const started = Date.now();
          const r = await client.callJson("ifs.version", {});
          const row = (r.value && r.value[0]) || r;
          const ifsOrigin = FlowProxy.ifsOriginOf(r);
          const addressMismatch = !!(ifsOrigin && new URL(IfsInstances.normalizeBaseUrl(message.baseUrl)).origin !== ifsOrigin);
          return sendResponse({ ok: true, ms: Date.now() - started, ifsOrigin, addressMismatch, featureUpdate: row.FeatureUpdate || row.FEATURE_UPDATE || null, serviceUpdate: row.ServiceUpdate || row.SERVICE_UPDATE || null, raw: r.value ? undefined : Object.keys(r).slice(0, 5) });
        }
        case "FP_ORGS": { // the Flow organisations of the signed-in user, and the one last seen in a Designer tab (only a preselection)
          const { [LAST_FLOW_ORG_KEY]: lastOrgId } = await chrome.storage.local.get(LAST_FLOW_ORG_KEY);
          const orgs = await FlowTransfer.listOrganisations({ flowFetch: boundFlowFetch() });
          return sendResponse({ ok: true, orgs, lastOrgId: lastOrgId || null });
        }
        case "FP_SETUP_STATE": { // read only: what exists in Flow, the connectors and environments to choose from
          const orgId = message.orgId || (await chrome.storage.local.get(LAST_FLOW_ORG_KEY))[LAST_FLOW_ORG_KEY];
          if (!orgId) throw new Error("Open a Flow Designer or Flow page once, so Buddy knows your Flow organisation.");
          const flowFetch = boundFlowFetch();
          const [connectors, allEnvironments] = await Promise.all([FlowTransfer.listConnectors({ flowFetch, orgId }), FlowEnvironments.listEnvironments({ flowFetch, orgId })]);
          const environments = allEnvironments.filter((e) => e.type !== "dev"); // development environments cannot be deployed to
          const envId = message.envId || (environments.find((e) => !e.isProduction && e.type === "test") || environments.find((e) => !e.isProduction) || {}).id;
          const state = await FlowProxySetup.inspect({ flowFetch, orgId, envId, packageName: message.packageName || undefined });
          return sendResponse({ ok: true, orgId, connectors: connectors.filter((c) => /rest/i.test(c.type || "")), environments, envId, state: { ...state, moduleState: state.module.state } });
        }
        case "FP_SETUP_RUN": { // creates only what is missing, then stores the endpoint address on the instance
          const orgId = message.orgId || (await chrome.storage.local.get(LAST_FLOW_ORG_KEY))[LAST_FLOW_ORG_KEY];
          if (!orgId) throw new Error("Open a Flow Designer or Flow page once, so Buddy knows your Flow organisation.");
          const flowFetch = boundFlowFetch();
          const connector = (await FlowTransfer.listConnectors({ flowFetch, orgId })).find((c) => c.id === message.connectorId);
          if (!connector) throw new Error("Choose the IFS connector first.");
          const environments = await FlowEnvironments.listEnvironments({ flowFetch, orgId });
          const env = environments.find((e) => e.id === message.envId);
          if (!env) throw new Error("Choose the environment first.");
          if (env.isProduction && !message.confirmProduction) throw new Error("That is a production environment. Confirm it explicitly to deploy there.");
          const steps = [];
          const result = await FlowProxySetup.run({ flowFetch, orgId, connector, envId: env.id, packageName: message.packageName || undefined, updateModule: !!message.updateModule, log: (m) => steps.push(m), progress: (p) => { try { chrome.runtime.sendMessage({ type: "FP_PROGRESS", runId: message.runId, ...p }, () => void chrome.runtime.lastError); } catch { /* no wizard open */ } } });
          // The endpoint is stored on an instance only by the guide's last step, after the endpoint has been probed.
          return sendResponse({ ok: true, steps, needsUpdate: !!result.needsUpdate, updated: !!result.updated, connectorMismatch: result.connectorMismatch || null, meta: { orgId, packageId: result.packageId, connectorId: connector.id, envId: env.id }, webhookUrl: result.connectorMismatch ? null : (result.webhookUrl || null) });
        }
        case "RENAME_INSTANCE":
          await instanceStore.renameInstance(message.baseUrl, message.name);
          return sendResponse({ ok: true });
        case "DELETE_INSTANCE":
          await instanceStore.deleteInstance(message.baseUrl);
          resetFlowRouting();
          return sendResponse({ ok: true });
        case "DISMISS_UNMATCHED_HOST": {
          // Remember the dismissal too, or the Tracker listener would re-add the host on its next IFS call.
          await enqueueTrackingWrite(async () => {
            const { [UNMATCHED_HOSTS_KEY]: hosts = [], [DISMISSED_HOSTS_KEY]: dismissed = [] } = await chrome.storage.session.get([UNMATCHED_HOSTS_KEY, DISMISSED_HOSTS_KEY]);
            await chrome.storage.session.set({
              [UNMATCHED_HOSTS_KEY]: hosts.filter((h) => h !== message.host),
              [DISMISSED_HOSTS_KEY]: dismissed.includes(message.host) ? dismissed : [...dismissed, message.host],
            });
          });
          return sendResponse({ ok: true });
        }
        case "GET_UNMATCHED_HOSTS": {
          const { [UNMATCHED_HOSTS_KEY]: hosts = [] } = await chrome.storage.session.get(UNMATCHED_HOSTS_KEY);
          return sendResponse({ ok: true, hosts });
        }
        case "GET_TRACKING_ENABLED":
          return sendResponse({ ok: true, enabled: await isTrackingEnabled() });
        case "SET_TRACKING_ENABLED":
          await chrome.storage.local.set({ [TRACKING_ENABLED_KEY]: message.enabled });
          return sendResponse({ ok: true });
        case "GET_TRACKED": {
          const key = TRACKED_PROJECTIONS_PREFIX + message.baseUrl;
          const { [key]: list = [] } = await chrome.storage.session.get(key);
          return sendResponse({ ok: true, tracked: list });
        }
        case "CLEAR_TRACKED": {
          const key = TRACKED_PROJECTIONS_PREFIX + message.baseUrl;
          await chrome.storage.session.remove(key);
          log("Cleared tracked projections for", message.baseUrl);
          return sendResponse({ ok: true });
        }
        case "SEARCH_PROJECTION": {
          const masterKey = await instanceStore.ensureMasterKey(IfsInstances.createOneShotPrompt(message.masterPassword));
          const token = await instanceStore.getIfsAuthToken(message.baseUrl, masterKey);
          const results = await ProjectionSearch.searchProjections(message.baseUrl, token, message.term);
          return sendResponse({ ok: true, results });
        }
        case "GET_DESIGNER_STATUS":
          return sendResponse({ ok: true, open: !!designerTabState, hasFlowToken: !!flowToken.get() });
        case "GET_MODULE_STATUSES": {
          // One pass for the whole tracked list, not one round-trip per row: findExistingModule
          // alone re-GETs the package's entire asset list every call, and getDesignerData re-GETs
          // the whole flow's designer JSON every call — with N tracked rows that was N×(at least 2)
          // sequential Connect REST calls on every 5s poll, which is exactly why Create/the list felt
          // slow and inconsistent (a transient failure partway through the sequential loop flashed
          // the error banner for that one poll). Fetch both lists ONCE here, match every name
          // against them locally.
          if (!designerTabState) {
            const statuses = {};
            for (const name of message.projectionNames) statuses[name] = { status: "no_designer", assetId: null, headVersionId: null };
            return sendResponse({ ok: true, statuses, packageModules: [] });
          }
          const tab = captureDesignerTab();
          const packageId = await resolvePackageIdFor(tab);
          const flowFetch = boundFlowFetch();
          const [assets, designerData] = await Promise.all([
            FlowModules.listAssets({ flowFetch, orgId: tab.orgId, packageId }),
            FlowDesignerTab.getDesignerData({ flowFetch, orgId: tab.orgId, itemId: tab.itemId })
          ]);
          const statuses = {};
          for (const name of message.projectionNames) {
            const moduleAsset = FlowModules.findModuleInList(assets, name);
            statuses[name] = {
              status: FlowDesignerTab.computeModuleStatus(moduleAsset, designerData.assets),
              assetId: moduleAsset ? moduleAsset.id : null,
              headVersionId: moduleAsset ? moduleAsset.mainBranch.headVersionId : null
            };
          }
          // Every module in the open flow's package, from the same two lists — the tracker's
          // second section.
          const packageModules = assets
            .filter((a) => a.type === "module")
            .map((a) => ({ name: a.name, status: FlowDesignerTab.computeModuleStatus(a, designerData.assets), assetId: a.id, headVersionId: a.mainBranch.headVersionId }))
            .sort((a, b) => a.name.localeCompare(b.name));
          log("Computed status for", message.projectionNames.length, "projection(s) and", packageModules.length, "package module(s) in one pass");
          return sendResponse({ ok: true, statuses, packageModules });
        }
        case "DEACTIVATE_MODULE":
          return sendResponse({ ok: true, result: await handleDeactivateModule(message) });
        case "CREATE_MODULE": { // Create always activates in the open flow too
          const created = await handleCreateModule(message);
          return sendResponse({ ok: true, result: await handleActivateModule(created) });
        }
        case "ACTIVATE_MODULE":
          return sendResponse({ ok: true, result: await handleActivateModule(message) });
        case "QR_GET_SETTINGS":
          return sendResponse({ ok: true, ...(await qrService.getGithubSettings()) });
        case "QR_SAVE_SETTINGS":
          return sendResponse({ ok: true, ...(await qrService.saveGithubSettings({ token: message.token, repo: message.repo }, await masterKey())) });
        case "QR_LIST":
          return sendResponse({ ok: true, ...(await qrService.listReports(await masterKey())) });
        case "QR_LIST_CACHED":
          return sendResponse({ ok: true, cache: await qrService.getCachedReports() });
        case "QR_SAVE":
          return sendResponse({ ok: true, report: await qrService.saveReport(await masterKey(), message.report) });
        case "QR_MOVE_UNOWNED":
          return sendResponse({ ok: true, ...(await qrService.moveUnowned(await masterKey())) });
        case "PERMISSION_SETS":
          return sendResponse({ ok: true, ...(await qrService.listPermissionSets(message.baseUrl, await masterKey())) });
        case "QR_DEPLOY":
          return sendResponse({ ok: true, outcome: await qrService.deploy(await masterKey(), message) });
        case "QR_HISTORY":
          return sendResponse({
            ok: true,
            deployments: message.qrId ? await qrService.historyForReport(message.qrId)
              : message.baseUrl ? await qrService.historyForInstance(message.baseUrl)
              : await qrService.historyAll()
          });
        case "CL_LIBRARY":
          return sendResponse({ ok: true, lus: await clService.listLibrary(await masterKey()) });
        case "CL_CREATE":
          return sendResponse({ ok: true, lu: await clService.createInLibrary(await masterKey(), message.lu) });
        case "CL_UPDATE":
          return sendResponse({ ok: true, lu: await clService.updateInLibrary(await masterKey(), message.id, message.lu) });
        case "CL_DELETE":
          await clService.deleteFromLibrary(await masterKey(), message.id);
          return sendResponse({ ok: true });
        case "CL_ENV_LIST":
          return sendResponse({ ok: true, lus: await clService.listEnvironment(message.baseUrl, await masterKey()) });
        case "CL_ENV_GET":
          return sendResponse({ ok: true, lu: await clService.getEnvironmentLu(message.baseUrl, await masterKey(), message.name) });
        case "CL_FLOW_PROPERTIES_PREFLIGHT":
          await handleFlowPropertiesPreflight(message);
          return sendResponse({ ok: true });
        case "CL_FLOW_MODULES_LIST": { // org-level (App Library) modules a Custom LU's functions can be added to
          const { orgId, flowFetch } = await flowPropertiesContext();
          const assets = await FlowModules.listAssets({ flowFetch, orgId, packageId: null });
          return sendResponse({ ok: true, modules: assets.filter((a) => a.type === "module").map((a) => a.name).sort((x, y) => x.localeCompare(y)) });
        }
        case "QR_ORG": // the Flow organisation the usage scan runs on (the last Designer org)
          return sendResponse({ ok: true, orgId: (await flowPropertiesContext()).orgId });
        case "QR_PROJECTION_MODULE":
          return sendResponse({ ok: true, result: await handleQuickReportsModule(message) });
        case "CL_FLOW_PROPERTIES_LOAD":
          return sendResponse({ ok: true, ...(await handleFlowPropertiesLoad(message)) });
        case "CL_FLOW_PROPERTIES_MODULE":
          return sendResponse({ ok: true, ...(await handleFlowPropertiesModule(message)) });
        case "CL_DEPLOY": {
          // Live step updates for the page that asked; nobody listening is fine.
          const onProgress = (progress) => chrome.runtime.sendMessage({ type: "CL_DEPLOY_PROGRESS", deployId: message.deployId, ...progress }).catch(() => {});
          return sendResponse({ ok: true, results: await clService.deploy(await masterKey(), message, onProgress) });
        }
        case "API_FETCH_SPEC":
          return sendResponse({ ok: true, result: await ApiModuleService.fetchSpec({ url: message.url, instanceStore, getMasterKey: masterKey }) });
        case "API_CREATE_MODULE": { // like CREATE_MODULE: save, then activate in the open flow
          const tab = captureDesignerTab();
          const packageId = await resolvePackageIdFor(tab);
          log("API_CREATE_MODULE start:", message.moduleName, "(", (message.code || "").length, "bytes )");
          const saved = await ApiModuleService.saveModule({ flowFetch: boundFlowFetch(), orgId: tab.orgId, packageId, moduleName: message.moduleName, code: message.code, log });
          return sendResponse({ ok: true, result: { ...(await handleActivateModule(saved)), mergeText: saved.mergeReport ? ModuleMerge.describeReport(saved.mergeReport) : "", mergeWarnings: saved.mergeReport ? saved.mergeReport.warnings : [] } });
        }
        case "FT_EXPORT": {
          const generator = `NovacuraBuddy ${chrome.runtime.getManifest().version}`;
          if (message.orgId) { // ticked in the environment tree: no Designer tab needed
            log("FT_EXPORT start: org", message.orgId, "packages", message.packageIds, "assets", message.assetIds);
            const pkg = await FlowTransfer.exportSelection({
              flowFetch: boundFlowFetch(), orgId: message.orgId, packageIds: message.packageIds, assetIds: message.assetIds, generator, log
            });
            return sendResponse({ ok: true, pkg });
          }
          const tab = captureDesignerTab();
          const packageId = await resolvePackageIdFor(tab);
          log("FT_EXPORT start: flow", tab.itemId, "package", packageId);
          const pkg = await FlowTransfer.exportFlow({ flowFetch: boundFlowFetch(), orgId: tab.orgId, packageId, itemId: tab.itemId, generator, log });
          return sendResponse({ ok: true, pkg });
        }
        case "FT_LIST_ASSETS":
          return sendResponse({ ok: true, assets: await FlowTransfer.listPackageAssets({ flowFetch: boundFlowFetch(), orgId: message.orgId, packageId: message.packageId || null }) });
        case "FT_ASSET_REFS":
          return sendResponse({ ok: true, assets: await FlowTransfer.listAssetRefs({ flowFetch: boundFlowFetch(), orgId: message.orgId, itemId: message.itemId }) });
        case "FT_REF_COUNTS":
          return sendResponse({ ok: true, counts: await FlowTransfer.countAssetRefs({ flowFetch: boundFlowFetch(), orgId: message.orgId, itemIds: message.itemIds }) });
        case "CM_CONTEXT": { // Flow Classic Migration: the sniffed Flow session token and the user id steps are attributed to
          const token = flowToken.get();
          if (!token) throw new Error("No Novacura Flow session found yet: open Flow (build.novacura.com) in a tab and click in it once.");
          const meRes = await FlowConnectRest.flowFetch(token, "/admin/security/api/v3/user/whoAmI");
          const me = meRes.ok ? await meRes.json().catch(() => ({})) : {};
          // The Designer wants a real GUID here. whoAmI's own field names are not documented, so take
          // the first GUID among its likely id fields, then the token's own claims.
          const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
          let claims = {};
          try {
            const b64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
            claims = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)));
          } catch { /* not a readable JWT */ }
          const candidates = [me.userBasicDto && me.userBasicDto.id, me.id, me.userId, me.user && me.user.id, me.oid, me.sub, claims.oid, claims.sub, claims.uid, claims.userId, claims.nameid, claims.user_id];
          const userId = candidates.find((c) => typeof c === "string" && GUID.test(c)) || "";
          if (!userId) throw new Error(`Could not find your Flow user id (whoAmI fields: ${Object.keys(me).join(", ") || "none"}; token claims: ${Object.keys(claims).join(", ") || "none"}).`);
          return sendResponse({ ok: true, token, userId });
        }
        case "IFS_FETCH": { // a page of the extension (which cannot route fetch itself) reads IFS of a Via-Flow instance through the background's routed fetch
          const origin = new URL(message.url).origin;
          if (!(await flowInstanceOfOrigin(origin))) throw new Error("IFS_FETCH is only for instances set to Via Flow.");
          const res = await fetch(message.url, message.init || {});
          return sendResponse({ ok: true, status: res.status, text: await res.text() });
        }
        case "CM_IFS_TOKEN": { // Flow Classic Migration: an IFS token to read projection metadata for module generation
          const via = await instanceStore.getInstance(message.baseUrl);
          if (via && via.mode === "flow") return sendResponse({ ok: true, token: "via-flow", viaFlow: true, origin: new URL(via.baseUrl).origin }); // the page then fetches through IFS_FETCH
          return sendResponse({ ok: true, token: await instanceStore.getIfsAuthToken(message.baseUrl, await masterKey()) });
        }
        case "FT_ORGS":
          return sendResponse({ ok: true, orgs: await FlowTransfer.listOrganisations({ flowFetch: boundFlowFetch() }) });
        case "FT_PACKAGES":
          return sendResponse({ ok: true, packages: await FlowTransfer.listPackages({ flowFetch: boundFlowFetch(), orgId: message.orgId }) });
        case "FT_DEFAULT_TARGET":
          return sendResponse({ ok: true, target: await handleFlowDefaultTarget(message) });
        case "FT_PLAN":
          return sendResponse({ ok: true, plan: await FlowTransfer.planImport({ flowFetch: boundFlowFetch(), pkg: message.pkg, orgId: message.orgId, packageId: message.packageId || null, layout: message.layout }) });
        case "FT_IMPORT": {
          log("FT_IMPORT start: into org", message.orgId, "package", message.packageId || "(App Library)");
          const flowFetch = boundFlowFetch();
          let generateCode = null;
          if (message.baseUrl) { // "Generate from IFS": the same code generation as Create module
            const masterKey = await instanceStore.ensureMasterKey(IfsInstances.createOneShotPrompt(message.masterPassword));
            const ifsToken = await instanceStore.getIfsAuthToken(message.baseUrl, masterKey);
            generateCode = async (projectionName) => {
              log("FT_IMPORT: generating", projectionName, "from", message.baseUrl);
              const inputs = await ProjectionSearch.fetchProjectionCodegenInputs(message.baseUrl, ifsToken, projectionName);
              return FlowModules.generateModuleCode({
                flowFetch, csdlXml: inputs.csdl, openApiJson: inputs.openApiJson,
                codeGenSubPath: inputs.codeGenSubPath, importSourcePath: inputs.projectionSubPath, withBatch: true
              });
            };
          }
          const outcome = await FlowTransfer.runImport({
            flowFetch, pkg: message.pkg, orgId: message.orgId, packageId: message.packageId || null, layout: message.layout,
            choices: message.choices, connectorMap: message.connectorMap, names: message.names, generateCode, log
          });
          await refreshIfOpen(message.orgId, outcome.results.filter((r) => r.choice === "update").map((r) => r.targetId));
          return sendResponse({ ok: true, outcome });
        }
        case "FLOW_CONTEXT": { // the open flow and the organisation the tab starts on
          const { [LAST_FLOW_ORG_KEY]: lastOrgId } = await chrome.storage.local.get(LAST_FLOW_ORG_KEY);
          let hub = null; // what the active Hub tab shows: a flow, a package or the organisation (Flow Analysis tab)
          try {
            const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
            const [activeTab] = await chrome.tabs.query({ active: true, windowId: win.id });
            hub = activeTab ? hubContext(activeTab.url || "") : null;
          } catch { hub = null; }
          return sendResponse({ ok: true, orgId: designerTabState ? designerTabState.orgId : lastOrgId || null, itemId: designerTabState ? designerTabState.itemId : null, versionId: designerTabState ? designerTabState.versionId || null : null, hasFlowToken: !!flowToken.get(), hub });
        }
        case "FLOW_ENVIRONMENTS": { // the org's environments, and where the given flows are deployed
          const flowFetch = boundFlowFetch();
          const environments = await FlowEnvironments.listEnvironments({ flowFetch, orgId: message.orgId });
          const deployed = {};
          for (const f of message.flows || []) deployed[f.id] = await FlowEnvironments.deployedIn({ flowFetch, orgId: message.orgId, packageId: f.packageId, assetId: f.id, environments }).catch(() => []);
          return sendResponse({ ok: true, environments, deployed });
        }
        case "FLOW_DEPLOY": { // the just committed head versions, read fresh after the push
          const flowFetch = boundFlowFetch();
          assetScanDone(message.orgId);
          const index = new Map((await assetScan(message.orgId, true)).assets.map((a) => [a.id, a]));
          // Apps and automations are products and not in the asset scan: the panel passes what it knows of them.
          const given = new Map((message.flows || []).map((f) => [f.id, f]));
          const flows = [];
          for (const id of message.assetIds) {
            const a = index.get(id), g = given.get(id) || {};
            let head = g.headVersionId || (a && a.mainBranch && a.mainBranch.headVersionId) || null;
            const packageId = a ? a.packageId : g.packageId;
            if (!head && packageId) { // the product's own record names its head version
              const res = await flowFetch(`/admin/application/api/v2/organisations/${message.orgId}/packages/${packageId}/products/${id}`).catch(() => null);
              const product = res && res.ok ? await res.json().catch(() => null) : null;
              head = product && product.mainBranch ? product.mainBranch.headVersionId : null;
            }
            flows.push({ id, type: a ? a.type : g.type, packageId, headVersionId: head });
          }
          log("FLOW_DEPLOY:", message.envId, flows.map((f) => f.id));
          return sendResponse({ ok: true, results: await FlowEnvironments.deploy({ flowFetch, orgId: message.orgId, envId: message.envId, flows }) });
        }
        case "CC_PLAN": { // the tree of flows that use the open asset, bottom to top (read-only)
          const onProgress = (current, total, name) => chrome.runtime.sendMessage({ type: "CC_PROGRESS", orgId: message.orgId, current, total, name }).catch(() => {});
          return sendResponse({ ok: true, plan: await FlowCommitChain.plan({ flowFetch: boundFlowFetch(), orgId: message.orgId, rootId: message.rootId, scanResult: await assetScan(message.orgId, true), log, onProgress }) });
        }
        // Flow Analysis (read-only): the side panel loads flows, versions and deployments through this one proxy.
        case "FA_HUB": return sendResponse(await faHub(message));
        case "FA_SIGNIN": return sendResponse(await faSignIn(message));
        case "CC_SHAPE": { // read-only: how a designer item stores its content (key names, sizes, step types; no content)
          const d = await FlowDesignerTab.getDesignerData({ flowFetch: boundFlowFetch(), orgId: message.orgId, itemId: message.itemId });
          const describe = (v, depth) => {
            if (Array.isArray(v)) {
              const kinds = {};
              for (const e of v) { const k = e && typeof e === "object" ? String(e.type || e.stepType || "object") : typeof e; kinds[k] = (kinds[k] || 0) + 1; }
              return `array(${v.length}) ${JSON.stringify(kinds)}`;
            }
            if (v && typeof v === "object") return depth > 0 ? `{ ${Object.entries(v).map(([k, x]) => `${k}: ${describe(x, depth - 1)}`).join(", ")} }` : `object(${Object.keys(v).join(",")})`;
            return typeof v === "string" ? `string(${v.length})` : String(v);
          };
          return sendResponse({ ok: true, text: Object.entries(d).map(([k, v]) => `${k}: ${describe(v, 1)}`).join("\n") });
        }
        case "CC_COMMIT": // one asset per message, so a long chain never hits the message timeout
          try {
            log("CC_COMMIT:", message.asset.name, message.asset.type);
            const out = await FlowCommitChain.commitOne({ flowFetch: boundFlowFetch(), orgId: message.orgId, asset: message.asset, bump: message.bump, log, commit: message.commit !== false, message: message.commitMessage });
            await refreshIfOpen(message.orgId, [message.asset.id]);
            return sendResponse({ ok: true, ...out });
          } finally { assetScanDone(message.orgId); }
        case "CC_UNDO":
          try {
            await FlowCommitChain.undoOne({ flowFetch: boundFlowFetch(), orgId: message.orgId, asset: message.asset, undo: message.undo });
            await refreshIfOpen(message.orgId, [message.asset.id]);
            return sendResponse({ ok: true });
          } finally { assetScanDone(message.orgId); }
        case "FD_SCAN": { // Flow dependency scanner: read-only, the scan only gets GET methods
          const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
          const ifs = { get: client.get, getText: client.getText };
          const onProgress = (step, current, total) =>
            chrome.runtime.sendMessage({ type: "FD_SCAN_PROGRESS", scanId: message.scanId, step, current, total }).catch(() => {});
          const result = { baseUrl: IfsInstances.normalizeBaseUrl(message.baseUrl), ...(await FlowDeps.runScan({ ifs, patterns: message.patterns, onProgress })) };
          await chrome.storage.local.set({ [FLOW_DEPS_PREFIX + result.baseUrl]: result });
          return sendResponse({ ok: true, result });
        }
        case "FD_FLOW_INDEX": {
          const { [LAST_FLOW_ORG_KEY]: lastOrgId } = await chrome.storage.local.get(LAST_FLOW_ORG_KEY);
          // The last good index is remembered: without an open Flow tab there is no Flow login, and the names should still show.
          const CACHE_KEY = "flowIndexCache";
          try {
            const index = await buildFlowIndex(designerTabState ? designerTabState.orgId : lastOrgId);
            await chrome.storage.local.set({ [CACHE_KEY]: { savedAt: Date.now(), index } });
            return sendResponse({ ok: true, index });
          } catch (err) {
            const { [CACHE_KEY]: cached } = await chrome.storage.local.get(CACHE_KEY);
            if (!cached) throw err;
            return sendResponse({ ok: true, index: { ...cached.index, stale: { savedAt: cached.savedAt, reason: err.message } } });
          }
        }
        case "ET_FLOW_AUTOMATIONS": { // Event Triggers: automations of the open Flow organisation with an active webhook (read-only)
          const { [LAST_FLOW_ORG_KEY]: lastOrgId } = await chrome.storage.local.get(LAST_FLOW_ORG_KEY);
          const orgId = designerTabState ? designerTabState.orgId : lastOrgId;
          if (!orgId || !flowToken.get()) throw new Error("Open a flow in the Flow Designer tab first: the automations are read from Flow.");
          const flowFetch = boundFlowFetch();
          const [scan, environments, accessKeys] = await Promise.all([
            assetScan(orgId), FlowEnvironments.listEnvironments({ flowFetch, orgId }), EventTriggers.listAccessKeys({ flowFetch, orgId }).catch(() => [])
          ]);
          const onProgress = (current, total) => chrome.runtime.sendMessage({ type: "ET_PROGRESS", current, total }).catch(() => {});
          const { automations, checked, failures } = await EventTriggers.listAutomations({ flowFetch, orgId, packages: scan.packages, environments, onProgress });
          return sendResponse({ ok: true, orgId, automations, accessKeys, environments, checked, failures });
        }
        case "ET_IFS_LISTS": { // Event Triggers: the queues and events of an IFS instance (read-only)
          const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
          const [queues, events] = await Promise.all([EventTriggers.listQueues(client), EventTriggers.listEvents(client)]);
          return sendResponse({ ok: true, queues, events });
        }
        case "ET_AUTOMATION_INPUTS": { // Event Triggers: the input variables of an automation (read-only)
          const { [LAST_FLOW_ORG_KEY]: lastOrgId } = await chrome.storage.local.get(LAST_FLOW_ORG_KEY);
          const orgId = message.orgId || (designerTabState ? designerTabState.orgId : lastOrgId);
          if (!orgId || !flowToken.get()) throw new Error("Open a flow in the Flow Designer tab first: the input is read from Flow.");
          return sendResponse({ ok: true, ...(await EventTriggers.listAutomationInputs({ flowFetch: boundFlowFetch(), orgId, automationId: message.automationId, itemId: message.itemId })) });
        }
        case "ET_EVENT_COLUMNS": { // Event Triggers: the columns of an IFS event, with their activation state (read-only)
          const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
          const [columns, parameters] = await Promise.all([EventTriggers.listEventColumns(client, message.eventLuName, message.eventId), EventTriggers.listEventParameters(client, message.eventLuName, message.eventId)]);
          const suggestions = Object.fromEntries((message.variables || []).map((v) => [v, EventTriggers.suggestColumn(v, columns)]));
          return sendResponse({ ok: true, columns, parameters, suggestions });
        }
        case "ET_PLAN": { // Event Triggers: what would be created and what exists already (read-only)
          const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
          return sendResponse({ ok: true, plan: await EventTriggers.plan(client, message.input) });
        }
        case "ET_LINK": { // Event Triggers: creates routing address, routing rule and event action (writes to IFS; only creates)
          const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
          log("ET_LINK:", message.baseUrl, message.input.automationName, message.input.eventLuName, message.input.eventId);
          const results = await EventTriggers.link(client, { ...message.input, accessKey: message.accessKey });
          log("ET_LINK done:", JSON.stringify(results.map((r) => [r.step, r.status])));
          return sendResponse({ ok: true, results });
        }
        case "PC_TARGETS": { // permission check: the IFS users (read-only)
          const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
          return sendResponse({ ok: true, users: await IfsPermissions.listUsers(client, await IfsPermissions.entitySets(client)) });
        }
        case "CL_IAM_USER": { // LU generator permission check: the IFS user the IAM client signs in as (read-only)
          const key = await masterKey();
          const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: key });
          const instance = await instanceStore.getInstance(message.baseUrl);
          const claims = LuPermissions.tokenClaims(await IfsClient.step("Get IFS access token", () => instanceStore.getIfsAuthToken(message.baseUrl, key)));
          const candidates = LuPermissions.userCandidates(claims, instance && instance.clientId);
          const sets = await IfsClient.step("Read PermissionSetHandling metadata", () => IfsPermissions.entitySets(client));
          const users = await IfsPermissions.listUsers(client, sets);
          return sendResponse({ ok: true, candidates, user: LuPermissions.matchUser(candidates, users), clientId: (instance && instance.clientId) || null, users, viaFlow: !!(instance && instance.mode === "flow") });
        }
        case "PC_COMPARE": { // permission check: required projections against a user's or permission sets' grants (read-only)
          const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
          const sets = await IfsClient.step("Read PermissionSetHandling metadata", () => IfsPermissions.entitySets(client));
          const grants = message.user ? await IfsPermissions.userProjections(client, sets, message.user)
            : await IfsPermissions.permissionSetProjections(client, sets, message.roles || []);
          // The permission sets a projection may be put into: the user's own customer sets, or the chosen ones.
          let assignable;
          if (message.user) assignable = await IfsPermissions.userPermissionSets(client, sets, message.user);
          else {
            const names = new Map((await IfsPermissions.listPermissionSets(client)).map((p) => [p.id, p.name]));
            assignable = message.roles.map((id) => ({ id, name: names.get(id) || id }));
          }
          const allowed = new Set(assignable.map((p) => p.id));
          const systemRows = message.required.filter((r) => r.system);
          message = { ...message, required: message.required.filter((r) => !r.system) };
          const { missing } = PermissionCheck.compare(message.required, grants.map((g) => g.projection));
          const missingSet = new Set(missing.map((r) => r.projection));
          const lowSet = new Set(PermissionCheck.tooLow(message.required, grants).map((r) => r.projection));
          const viaOf = new Map(grants.map((g) => [g.projection.toLowerCase(), g.via]));
          // The sets that give the projection, as IFS reports them for the user (a second source next to the
          // ProjectionGrant list, which can lag behind a fresh grant).
          const givenBy = new Map();
          for (const g of grants) {
            const key = g.projection.toLowerCase();
            if (!givenBy.has(key)) givenBy.set(key, new Set());
            const pick = [g.grantingSet, g.userSet].find((id) => id && allowed.has(id));
            if (pick) givenBy.get(key).add(pick);
          }
          const rows = [];
          let warning = null;
          const ifsToken = await IfsClient.step("Get IFS access token", async () => instanceStore.getIfsAuthToken(message.baseUrl, await masterKey()));
          for (const r of message.required) {
            // A projection IFS does not know cannot be granted (name typo, other IFS version, removed).
            let found = true;
            // `known`: a projection the caller knows exists (the generator calls it); the explorer does not list every one (e.g. EntityConfigHandling).
            if (!r.known) try { found = !!(await ProjectionSearch.queryProjectionMeta(message.baseUrl, ifsToken, r.projection)); } catch (e) { warning = warning || `Could not check whether ${r.projection} exists: ${e.message}`; }
            if (!found) { rows.push({ ...r, state: "notfound", current: [], managed: [], others: [], via: null }); continue; }
            let all = [];
            try { all = await IfsPermissions.permissionSetsGranting(client, sets, r.projection); } catch (e) { warning = warning || `Could not read which permission sets grant ${r.projection}: ${e.message}`; }
            rows.push({
              ...r,
              state: missingSet.has(r.projection) ? "missing" : lowSet.has(r.projection) ? "low" : "ok",
              current: [...new Set([...all.filter((p) => !p.managed && allowed.has(p.role)).map((p) => p.role), ...(givenBy.get(r.projection.toLowerCase()) || [])])], // editable sets of the user that grant it
              managed: all.filter((p) => p.managed).map((p) => p.role), // IFS-delivered sets that grant it
              others: all.filter((p) => !p.managed && !allowed.has(p.role)).map((p) => p.role), // customer sets that grant it but the user does not have
              via: viaOf.get(r.projection.toLowerCase()) || null
            });
          }
          for (const r of systemRows) {
            let result;
            try { result = await IfsPermissions.systemPrivilege(client, sets, { user: message.user, roles: message.roles }, r.projection); }
            catch (e) { result = { state: "unknown", detail: e.message }; }
            rows.push({ ...r, state: `system-${result.state}`, detail: result.detail, current: [], managed: [], others: [] });
          }
          return sendResponse({ ok: true, assignable, rows, warning, user: message.user || null });
        }
        case "PC_APPLY": { // permission check: the changes the user confirmed in the panel (writes to IFS)
          const valid = Array.isArray(message.changes) && message.changes.length > 0 && message.changes.every((c) =>
            ["grant", "revoke", "assign", "grantsys"].includes(c.type) && typeof c.role === "string" && c.role &&
            (c.type === "assign" ? typeof c.user === "string" && c.user : c.type === "grantsys" ? typeof c.privilege === "string" && c.privilege : typeof c.projection === "string" && c.projection));
          if (!valid) return sendResponse({ ok: false, error: "No valid changes to apply — nothing was changed." });
          log("PC_APPLY:", message.changes.length, "change(s) on", message.baseUrl);
          const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
          const sets = await IfsPermissions.entitySets(client);
          const outcome = await IfsPermissions.applyChanges(client, sets, message.changes);
          log("PC_APPLY done:", JSON.stringify(outcome.results.map((r) => [r.change.type, r.change.role, r.ok])));
          return sendResponse({ ok: true, ...outcome });
        }
        case "PSC_SETS": { // compare permission sets: the customer permission sets of an instance (read-only)
          const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
          return sendResponse({ ok: true, sets: await IfsPermissions.listPermissionSets(client) });
        }
        case "PSC_READ": { // compare permission sets: the grants of the chosen sets on one instance (read-only)
          const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
          const sets = await IfsPermissions.entitySets(client);
          return sendResponse({ ok: true, data: await IfsPermissions.readPermissionSets(client, sets, message.roles || []) });
        }
        case "PSC_APPLY": { // compare permission sets: the changes the user confirmed for ONE instance (writes to IFS)
          const valid = Array.isArray(message.changes) && message.changes.length > 0 && message.changes.every((c) =>
            ["create", "grant", "revoke"].includes(c.type) && typeof c.role === "string" && c.role &&
            (c.type === "create" || (typeof c.projection === "string" && c.projection)));
          if (!valid) return sendResponse({ ok: false, error: "No valid changes to apply — nothing was changed." });
          log("PSC_APPLY:", message.changes.length, "change(s) on", message.baseUrl);
          const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
          const outcome = await IfsPermissions.applyChanges(client, await IfsPermissions.entitySets(client), message.changes);
          log("PSC_APPLY done:", JSON.stringify(outcome.results.map((r) => [r.change.type, r.change.role, r.ok])));
          return sendResponse({ ok: true, ...outcome });
        }
        case "PC_SCAN": { // permission check step 1: the IFS projections the open flow (and what it uses) calls; read-only
          const tab = captureDesignerTab();
          const packageId = await resolvePackageIdFor(tab);
          const pkg = await FlowTransfer.exportFlow({ flowFetch: boundFlowFetch(), orgId: tab.orgId, packageId, itemId: tab.itemId, generator: `NovacuraBuddy ${chrome.runtime.getManifest().version}`, log });
          return sendResponse({ ok: true, flowName: pkg.assets[tab.itemId] ? pkg.assets[tab.itemId].name : null, projections: PermissionCheck.projectionUsage(pkg, FlowDocumentation.projectionNamesIn, ModuleCompare), ...PermissionCheck.usageByConnector(pkg, FlowDocumentation.projectionNamesIn, ModuleCompare) });
        }
        // Entity Check: which IFS projections a flow / package / organisation uses and whether IFS has them enabled.
        case "EC_SCAN_CURRENT": { // the open flow and everything it uses; read-only
          const tab = captureDesignerTab();
          const packageId = await resolvePackageIdFor(tab);
          const pkg = await FlowTransfer.exportFlow({ flowFetch: boundFlowFetch(), orgId: tab.orgId, packageId, itemId: tab.itemId, generator: `NovacuraBuddy ${chrome.runtime.getManifest().version}`, log });
          const flowName = pkg.assets[tab.itemId] ? pkg.assets[tab.itemId].name : "Open flow";
          const usage = new Map();
          for (const a of Object.values(pkg.assets || {})) EntityCheck.addUsage(usage, FlowDocumentation.projectionNamesIn(a), a.name);
          return sendResponse({ ok: true, flowName, usage: [...usage].map(([projection, where]) => ({ projection, where: [...where] })) });
        }
        case "EC_ASSETS": { // the assets of a package (and the App Library), or of the whole organisation
          const flowFetch = boundFlowFetch();
          const locations = [{ id: null, name: "App Library" }];
          const packages = await FlowTransfer.listPackages({ flowFetch, orgId: message.orgId });
          for (const p of packages) if (!message.packageId || p.id === message.packageId) locations.push({ id: p.id, name: p.name });
          const assets = [];
          for (const loc of locations) {
            try {
              for (const a of await FlowModules.listAssets({ flowFetch, orgId: message.orgId, packageId: loc.id })) assets.push({ id: a.id, name: a.name, type: a.type, packageName: loc.name, versionId: a.mainBranch ? a.mainBranch.headVersionId : null });
            } catch (e) { log("EC_ASSETS: could not list", loc.name, e.message); }
          }
          return sendResponse({ ok: true, assets });
        }
        case "EC_ASSET": { // the projections one module or flow refers to; read-only
          const flowFetch = boundFlowFetch();
          let text;
          if (message.assetType === "module") text = await FlowTransfer.readModuleSource({ flowFetch, orgId: message.orgId, assetId: message.assetId, versionId: message.versionId });
          else text = ModuleCompare.flowText(await FlowDesignerTab.getDesignerData({ flowFetch, orgId: message.orgId, itemId: message.assetId }));
          return sendResponse({ ok: true, names: EntityCheck.namesInText(text) });
        }
        case "EC_STATUS": { // the IFS state (Active) of the given projections; read-only
          const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
          return sendResponse({ ok: true, meta: await EntityCheck.readMeta(client, message.names || []) });
        }
        case "EC_SET": { // user-clicked per projection: switches Active in IFS (write, experimental), read back
          if (!message.projection) return sendResponse({ ok: false, error: "No projection given." });
          const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
          log("EC_SET:", message.projection, "->", !!message.active, "on", message.baseUrl);
          const row = await EntityCheck.setActive(client, message.projection, !!message.active);
          const grants = []; // enabling also grants the projection to the ticked permission sets
          if (message.active) for (const role of message.roles || []) {
            try { await IfsPermissions.grantProjection(client, message.projection, role); grants.push({ role, ok: true }); }
            catch (e) { grants.push({ role, ok: false, error: e.message }); }
          }
          return sendResponse({ ok: true, row, grants });
        }
        case "FDOC_GENERATE": { // documentation of the open flow: read-only Flow calls, IFS only when asked for
          const tab = captureDesignerTab();
          const packageId = await resolvePackageIdFor(tab);
          const flowFetch = boundFlowFetch();
          const progress = (step, current, total) => chrome.runtime.sendMessage({ type: "FDOC_PROGRESS", step, current, total }).catch(() => {});
          progress("Reading the flow and everything it uses");
          const pkg = await FlowTransfer.exportFlow({ flowFetch, orgId: tab.orgId, packageId, itemId: tab.itemId, generator: `NovacuraBuddy ${chrome.runtime.getManifest().version}`, log });
          progress("Finding where it is used");
          const scan = await assetScan(tab.orgId);
          // A flow can only use its own package's assets and the App Library, so a packaged asset is
          // looked for in its package and the library; a global one (no package) in every package.
          const { refs, failed } = await FlowDocumentation.readReferences({ flowFetch, orgId: tab.orgId, assets: scan.assets.filter((a) => !packageId || a.packageId === packageId || a.packageId === null), onProgress: (c, t) => progress("Reading flows to find where it is used", c, t) });
          const usedBy = FlowDocumentation.computeUsedBy(scan.assets, refs);
          const packageNames = new Map(scan.assets.map((a) => [a.id, a.packageName]));
          const packageById = new Map(scan.packages.map((p) => [p.id, p.name]));
          for (const a of Object.values(pkg.assets)) a.packageName = packageNames.get(a.id) || packageById.get(a.packageId) || null;
          let ifs = null;
          if (message.baseUrl) {
            progress("Scanning IFS for callers");
            const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
            const result = await FlowDeps.runScan({ ifs: { get: client.get, getText: client.getText }, onProgress: (step, c, t) => progress(`IFS scan: ${step}`, c, t) });
            const instance = (await instanceStore.listInstances()).find((i) => IfsInstances.normalizeBaseUrl(i.baseUrl) === IfsInstances.normalizeBaseUrl(message.baseUrl));
            ifs = { instanceName: instance ? instance.name : message.baseUrl, scannedAt: result.scannedAt, chains: FlowDocumentation.ifsChainsFor(result.chains, await buildFlowIndex(tab.orgId), Object.keys(pkg.assets)) };
          }
          let projectionCategories = null;
          if (message.baseUrl) { // Custom LU projections are recognised by their IFS category
            projectionCategories = {};
            const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
            for (const name of FlowDocumentation.allProjectionNames(pkg)) {
              try {
                const res = await client.get(`/main/ifsapplications/projection/v1/ProjectionExplorer.svc/ProjExplorerQuerySet?$filter=ProjectionName eq '${name.replace(/'/g, "")}'&$select=ProjectionName,Categories`);
                const row = (res.value || [])[0];
                if (row) projectionCategories[name] = row.Categories || "";
              } catch (e) { /* unreadable projection: judged by its name only */ }
            }
          }
          let projectionDetails = null;
          if (message.baseUrl && message.bpmLevel === "high") { // what each IFS projection contains (entities, fields)
            progress("Reading the IFS projections the flow uses");
            projectionDetails = {};
            const token = await instanceStore.getIfsAuthToken(message.baseUrl, await masterKey());
            const usedText = Object.values(pkg.assets).map((a) => a.designer ? JSON.stringify(a.designer.data || []) : String(a.source || "")).join("\n");
            for (const name of FlowDocumentation.allProjectionNames(pkg)) {
              try {
                const meta = await ProjectionSearch.queryProjectionMeta(message.baseUrl, token, name);
                const serviceUrl = await ProjectionSearch.getServiceUrl(message.baseUrl, token, name, meta && meta.Categories);
                if (!serviceUrl) throw new Error("no service URL");
                const csdl = await ProjectionSearch.fetchIfsText(ProjectionSearch.resolveIfsUrl(message.baseUrl, serviceUrl) + "/$metadata", token);
                projectionDetails[name] = FlowDocumentation.summariseCsdl(csdl, usedText);
              } catch (e) { log("Documentation: projection details not read for", name, e.message); projectionDetails[name] = null; }
            }
          }
          // Apps, boards and automations are products. The flow open in the Designer may be one of them (its
          // item id is the product id, not an asset id), so its name, kind and history come from the product.
          let products = null;
          let ownProduct = null;
          if (packageId) {
            try {
              const res = await flowFetch(`/admin/application/api/v2/organisations/${tab.orgId}/packages/${packageId}/products`);
              if (res.ok) {
                const all = (await res.json()) || [];
                const assetOf = (p) => p.assetDto ? p.assetDto.assetId : (((p.mainBranch || {}).versionInfo || {}).assets || []).find((u) => !u.usedIndirectly)?.assetId;
                ownProduct = all.find((p) => p.id === tab.itemId) || null;
                products = all.filter((p) => p.id === tab.itemId || assetOf(p) === tab.itemId).map((p) => ({ id: p.id, name: p.name, type: p.type }));
              }
            } catch (e) { log("Documentation: products not read:", e.message); }
          } else products = [];
          const rootAsset = pkg.assets[tab.itemId];
          // The Designer's own read of the open item names its kind (itemType: application, page, automation,
          // component, module) and, when present, its name; it works for products as well as assets.
          let itemType = null;
          try {
            const own = await FlowDesignerTab.getDesignerData({ flowFetch, orgId: tab.orgId, itemId: tab.itemId });
            itemType = own.itemType || own.libraryItemType || null;
            const ownName = own.name || own.itemName || own.title || null;
            if (rootAsset && ownName && (!ownProduct)) rootAsset.name = ownName;
            if (rootAsset && !rootAsset.description && typeof own.description === "string") rootAsset.description = own.description;
            log("Documentation: designer item keys:", Object.keys(own).join(","), "itemType:", itemType);
          } catch (e) { log("Documentation: designer item not read:", e.message); }
          if (ownProduct && rootAsset) {
            rootAsset.name = ownProduct.name || rootAsset.name;
            rootAsset.description = rootAsset.description || ownProduct.description || "";
            rootAsset.packageId = packageId;
            const own = scan.packages.find((p) => p.id === packageId);
            if (own) rootAsset.packageName = own.name;
            if (!scan.assets.some((a) => a.id === tab.itemId)) scan.assets.push({ id: tab.itemId, name: rootAsset.name, type: "component", mainBranch: ownProduct.mainBranch || null, packageId, packageName: rootAsset.packageName });
          }
          let contributors = null;
          try { // names of whoever committed or saved the assets; read-only, left out if users can't be read
            const users = await FlowDocumentation.readUsers({ flowFetch, orgId: tab.orgId });
            contributors = FlowDocumentation.contributorsOf({ scanAssets: scan.assets, assetIds: Object.keys(pkg.assets), rootId: tab.itemId, users });
          } catch (e) { log("Documentation: contributors not read:", e.message); }
          const orgs = await FlowTransfer.listOrganisations({ flowFetch }).catch(() => []);
          const orgName = (orgs.find((o) => o.id === tab.orgId) || {}).name || null;
          const files = FlowDocumentation.buildDocs({ pkg, rootId: tab.itemId, usedBy, ifs, projectionCategories, contributors, products, itemType, notes: message.notes, orgName, design: message.design !== false, docLevel: message.docLevel, bpmLevel: message.bpmLevel, projectionDetails });
          const rootName = pkg.assets[tab.itemId].name;
          return sendResponse({ ok: true, name: rootName, files, stats: { assets: Object.keys(pkg.assets).length, usedBy: (usedBy[tab.itemId] || []).length, ifsChains: ifs ? (ifs.chains[tab.itemId] || []).length : null, unreadFlows: failed } });
        }
        // Module compare: the results page runs the scan (ModuleCompare.runScan) and calls these
        // short reads one by one, so no single message outlives the service worker. Nothing here
        // writes; MC_GENERATE only returns code from Flow's code generator.
        case "MC_ASSETS": {
          const assets = await FlowModules.listAssets({ flowFetch: boundFlowFetch(), orgId: message.orgId, packageId: message.packageId || null });
          return sendResponse({ ok: true, assets: assets.map((a) => ({ id: a.id, name: a.name, type: a.type, mainBranch: a.mainBranch ? { headVersionId: a.mainBranch.headVersionId } : null })) });
        }
        case "MC_SOURCE":
          return sendResponse({ ok: true, source: await FlowTransfer.readModuleSource({ flowFetch: boundFlowFetch(), orgId: message.orgId, assetId: message.assetId, versionId: message.versionId }) });
        case "MC_GENERATE": {
          const ifsToken = await instanceStore.getIfsAuthToken(message.baseUrl, await masterKey());
          const meta = await ProjectionSearch.queryProjectionMeta(message.baseUrl, ifsToken, message.projection);
          if (!meta) return sendResponse({ ok: true, notFound: true, error: `Projection ${message.projection} was not found in the IFS instance.` });
          let inputs;
          try {
            inputs = await ProjectionSearch.fetchProjectionCodegenInputs(message.baseUrl, ifsToken, message.projection);
          } catch (e) {
            if (/No Main, Integration, or ExternalB2B service URL/.test(e.message)) return sendResponse({ ok: true, notFound: true, error: `Projection ${message.projection} exists in IFS but has no service URL.` });
            throw e;
          }
          const code = await FlowModules.generateModuleCode({
            flowFetch: boundFlowFetch(), csdlXml: inputs.csdl, openApiJson: inputs.openApiJson,
            codeGenSubPath: inputs.codeGenSubPath, importSourcePath: inputs.projectionSubPath, withBatch: true
          });
          return sendResponse({ ok: true, code });
        }
        case "MC_FLOW": { // a flow's module references and its step data as text
          const d = await FlowDesignerTab.getDesignerData({ flowFetch: boundFlowFetch(), orgId: message.orgId, itemId: message.itemId });
          const assets = (d.assets || []).map(({ assetId, usedIndirectly }) => ({ assetId, usedIndirectly: !!usedIndirectly }));
          const wanted = new Set(message.moduleIds || []);
          const uses = assets.some((r) => !r.usedIndirectly && wanted.has(r.assetId));
          // Per step (arrows aside) its label and text, so the results can name the steps that are hit.
          const steps = !uses ? [] : [...FlowDesignerData.materialize(d.data)].filter(([, e]) => e.kind !== "arrow").map(([id, e]) => ({
            id, label: String(e.label || e.name || (e.configuration && e.configuration.label) || e.stepType || e.kind || id), text: ModuleCompare.flowText({ data: [e] }),
            location: e.location || null // where the Designer draws it (its canvas has no step elements)
          })).filter((st) => st.text);
          return sendResponse({ ok: true, assets, text: uses ? ModuleCompare.flowText(d) : "", steps });
        }
        case "STEP_SQL_MANY": { // the web client's content script: the SQL of the Database steps in the Diagnostic panel's log
          if (!flowToken.get()) return sendResponse({ ok: false, error: "Open a Flow Designer tab (build.novacura.com) once so the extension can read the flow" });
          const r = await FlowStepSql.resolveSteps({ flowFetch: boundFlowFetch(), orgId: message.orgId, packageId: message.packageId, apps: message.versions || [], flowName: message.flowName || "", stepNames: message.stepNames || [] });
          return sendResponse({ ok: true, steps: r.steps, tried: r.tried, flowFound: r.flowFound });
        }
        // Quick Report usage scan: the results page runs QrUsage.runScan and calls these two read-only
        // calls (plus MC_ASSETS / FT_PACKAGES for the lists).
        case "QRU_FLOW": { // the Quick Report ids one flow calls
          const d = await FlowDesignerTab.getDesignerData({ flowFetch: boundFlowFetch(), orgId: message.orgId, itemId: message.itemId });
          return sendResponse({ ok: true, ids: QrUsage.findQuickReportIds(ModuleCompare.flowText(d)) });
        }
        case "QRU_NAMES": { // descriptions of the given Quick Report ids from IFS
          const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
          return sendResponse({ ok: true, names: await QrUsage.readNames(client.get, message.ids) });
        }
        case "QRU_DETAIL": { // one Quick Report's SQL and fields from IFS (read-only)
          const client = IfsClient.forInstance({ instanceStore, baseUrl: message.baseUrl, masterKey: await masterKey() });
          return sendResponse({ ok: true, details: await QrUsage.readDetails(client.get, message.id) });
        }
        case "MC_FLOW_MARKS": { // the Designer's content script: the newest scan that marks this flow
          const { [MODULE_COMPARE_MARKS_KEY]: index = {} } = await chrome.storage.local.get(MODULE_COMPARE_MARKS_KEY);
          const hit = Object.values(index)
            .filter((e) => e.orgId === message.orgId && e.flows && e.flows[message.itemId])
            .sort((a, b) => String(b.scannedAt).localeCompare(String(a.scannedAt)))[0];
          return sendResponse({ ok: true, marks: hit ? { ...hit.flows[message.itemId], scan: { orgId: hit.orgId, packageId: hit.packageId, baseUrl: hit.baseUrl } } : null });
        }
        case "AG_LOAD": { // the package page's content script: who uses each local asset (read-only, cached per package)
          const agFetch = boundFlowFetch();
          const envIds = await FlowEnvironments.listEnvironments({ flowFetch: agFetch, orgId: message.orgId }).then((l) => (l || []).map((e) => e.id), () => []);
          const data = await AssetGroups.load({ flowFetch: agFetch, orgId: message.orgId, packageId: message.packageId, envIds, force: !!message.force });
          return sendResponse({ ok: true, data });
        }
        case "CL_FLOW_CONNECTORS": { // the Designer's content script: which connector each step of the open flow uses (read-only)
          const designer = await FlowDesignerTab.getDesignerData({ flowFetch: boundFlowFetch(), orgId: message.orgId, itemId: message.itemId });
          return sendResponse({ ok: true, steps: ConnectorLabels.stepConnectors(designer) });
        }
        case "PIN_OPEN_PANEL": { // the "Open pinned step" button in the Designer: show the Pin step tab
          const opening = _sender.tab ? chrome.sidePanel.open({ tabId: _sender.tab.id }).then(() => true, () => false) : Promise.resolve(false);
          await chrome.storage.local.set({ nbOpenTab: { tab: "step-pin", at: Date.now() } });
          return sendResponse({ ok: true, opened: await opening });
        }
        case "PIN_FROM_PAGE": { // the Pin Step button in the Designer's step window: pin the step, open Buddy on the Pin step tab
          // Opening the side panel needs the click's user gesture, so it is asked for before anything is awaited.
          const opening = _sender.tab ? chrome.sidePanel.open({ tabId: _sender.tab.id }).then(() => true, () => false) : Promise.resolve(false);
          const { [StepPinStore.KEY]: stored } = await chrome.storage.local.get(StepPinStore.KEY);
          if (stored && stored.on === false) { await chrome.storage.local.set({ nbOpenTab: { tab: "step-pin", at: Date.now() } }); return sendResponse({ ok: false, error: "Pinning is switched off in the Pin step tab", opened: await opening }); }
          if (!message.step || !message.step.title) return sendResponse({ ok: false, error: "The step window could not be read", opened: await opening });
          await chrome.storage.local.set({ [StepPinStore.KEY]: StepPinStore.addPin(stored, message.flow, message.step), nbOpenTab: { tab: "step-pin", at: Date.now() }, stepPinSession: true });
          return sendResponse({ ok: true, opened: await opening });
        }
        case "MC_PAGE_PROBE": { // read-only look at how the Designer page draws its canvas (for placing the marks)
          const [res] = await chrome.scripting.executeScript({ target: { tabId: _sender.tab.id }, world: "MAIN", func: designerPageProbe });
          return sendResponse({ ok: true, text: res && res.result });
        }
        case "MC_OPEN_FLOW": { // opens (or switches to) the flow in the Designer; the content script focuses the step
          const url = `https://build.novacura.com/admin/design/designer/organizations/${message.orgId}/items/${message.flowId}`;
          await chrome.storage.local.set({ mcFocusRequest: { orgId: message.orgId, flowId: message.flowId, stepId: message.stepId || null, at: Date.now() } });
          const tabs = await chrome.tabs.query({ url: "https://build.novacura.com/*" });
          const open = tabs.find((t) => (t.url || "").startsWith(url));
          if (open) {
            await chrome.tabs.update(open.id, { active: true });
            await chrome.windows.update(open.windowId, { focused: true }).catch(() => {});
          } else {
            await chrome.tabs.create({ url });
          }
          return sendResponse({ ok: true });
        }
        case "MC_OPEN_RESULTS": {
          const q = new URLSearchParams({ orgId: message.orgId, packageId: message.packageId || "", baseUrl: message.baseUrl });
          await chrome.tabs.create({ url: chrome.runtime.getURL(`module-compare.html?${q}`) });
          return sendResponse({ ok: true });
        }
        case "MC_LAST_RESULT": {
          const key = moduleCompareKey(message);
          const { [key]: result = null } = await chrome.storage.local.get(key);
          // The side panel only needs the headline; the full result can be too large for a message.
          return sendResponse({ ok: true, result: result && { scannedAt: result.scannedAt, modules: result.modules.map((m) => ({ status: m.status })) } });
        }
        case "MC_UPDATE": { // user-clicked per module: commits the regenerated code, the same calls as Create module
          const flowFetch = boundFlowFetch();
          log("MC_UPDATE:", message.assetId, "in org", message.orgId, "package", message.packageId || "(App Library)");
          const { branch, report: mergeReport } = await FlowModules.commitMergedModuleCode({ flowFetch, orgId: message.orgId, packageId: message.packageId || null, assetId: message.assetId, flowScriptCode: message.code, isNew: false });
          if (mergeReport) log("MC_UPDATE custom code merge:", ModuleMerge.describeReport(mergeReport) || "no custom blocks", mergeReport.warnings);
          // The stored scan now shows this module as up to date.
          const key = moduleCompareKey(message);
          const { [key]: stored = null } = await chrome.storage.local.get(key);
          if (stored) {
            const m = stored.modules.find((x) => x.id === message.assetId);
            if (m) { m.updatedAt = new Date().toISOString(); m.updated = true; }
            await chrome.storage.local.set({ [key]: stored });
          }
          await refreshIfOpen(message.orgId, message.flowIds || []);
          return sendResponse({ ok: true, headVersionId: branch.headVersionId });
        }
        case "FD_LAST_RESULT": {
          const key = FLOW_DEPS_PREFIX + IfsInstances.normalizeBaseUrl(message.baseUrl);
          const { [key]: result = null } = await chrome.storage.local.get(key);
          return sendResponse({ ok: true, result });
        }
        case "GET_UPDATE_INFO": {
          // Fire and forget: a fresh result lands in storage and the panel's onChanged listener re-renders the banner.
          runUpdateCheckIfDue().catch((e) => logError("Update check failed:", e.message));
          const info = await readUpdateInfo();
          const { [UPDATE_DISMISSED_KEY]: dismissedVersion } = await chrome.storage.local.get(UPDATE_DISMISSED_KEY);
          return sendResponse({ ok: true, info, dismissed: !!info && !!info.available && info.version === dismissedVersion });
        }
        case "DISMISS_UPDATE":
          await chrome.storage.local.set({ [UPDATE_DISMISSED_KEY]: message.version });
          return sendResponse({ ok: true });
        default:
          return sendResponse({ ok: false, error: `Unknown message type: ${message.type}` });
      }
    } catch (e) {
      logError("Message", message.type, "failed:", e.message, e.stack);
      if (e.service === "connect" && e.status === 401) flowToken.clear();
      sendResponse({ ok: false, error: e.message, service: e.service, httpStatus: e.status, code: e.code, needsMasterPassword: e.code === "MASTER_PASSWORD_REQUIRED" });
    }
  })();
  return true; // keep the message channel open for the async response
});
