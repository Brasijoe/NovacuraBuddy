/* Flow (Hub) API calls for Flow Analysis, ported from the standalone Novacura Flow Analysis extension (v2.12.0). One function per call;
 * all are read-only and go through the background page with the Flow session token Buddy captured from build.novacura.com. */
(function (global) {
  "use strict";
  const APP = "/application/api/v2"; // the background page adds the /admin prefix

  class HubError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }

  /* Every call goes through the extension's background page (FA_HUB), which holds the Flow session token and only lets
     read-only calls through (any GET, plus the two read-only POST lookups: versions/batch and deploymentoverview). */
  async function hubFetch(path, { text = false, json } = {}) {
    const r = await new Promise((resolve) => chrome.runtime.sendMessage({ type: "FA_HUB", path: (path.startsWith("/board/") ? "" : "/admin") + path, text, json }, (resp) => {
      resolve(chrome.runtime.lastError || !resp ? { ok: false, status: 0, error: (chrome.runtime.lastError && chrome.runtime.lastError.message) || "No response from the extension's background page." } : resp);
    }));
    if (r.ok) return r.body;
    if (r.status === 401) throw new HubError("The Flow sign-in has expired. Reload the Flow tab (and click in it once), then try again.", 401);
    if (r.status === 403) throw new HubError(`No access to ${path} with this Flow account.`, 403);
    throw new HubError(r.error || `HTTP ${r.status} for ${path}`, r.status);
  }

  const org = (orgId) => `${APP}/organisations/${encodeURIComponent(orgId)}`;
  const pkg = (orgId, packageId) => `${org(orgId)}/packages/${encodeURIComponent(packageId)}`;
  const item = (orgId, itemId) => `${org(orgId)}/items/${encodeURIComponent(itemId)}`;

  // ---------- Security ----------
  const getWhoAmI = () => hubFetch("/security/api/v3/user/whoAmI");
  /* Environments of the organisation [{id, type, typeName, name, kind, order, …}] and the users [{id, name, email, …}]
     (both seen with their answers in a HAR of the deployment overview page, 2026-11-19). */
  const getEnvironments = (orgId) => hubFetch(`/security/api/v3/environment/organization/${encodeURIComponent(orgId)}`);
  const getOrgUsers = (orgId) => hubFetch(`/security/api/v3/user/organization/${encodeURIComponent(orgId)}`);
  /* A user of the organisation (the designer calls it for the signed-in user; seen in a HAR 2026-11-19, answer not captured). */
  const getUser = (userId, orgId) => hubFetch(`/security/api/v3/user/${encodeURIComponent(userId)}/organization/${encodeURIComponent(orgId)}`);

  // ---------- Packages and contents ----------
  const getPackages = (orgId) => hubFetch(`${org(orgId)}/packages`);
  /* The package's own assets (components, modules, …), as Buddy lists them elsewhere. */
  const getPackageAssets = (orgId, packageId) => hubFetch(`${pkg(orgId, packageId)}/assets`);
  const getProducts = (orgId, packageId) => hubFetch(`${pkg(orgId, packageId)}/products`);

  /* Assets of the App Library (every application of the organisation can use them). */
  const getLibraryAssets = (orgId) => hubFetch(`${org(orgId)}/assets`);
  /* The organisation's flow variables as the Hub's Variables page lists them (it shows only type oneValuePerEnvironment; its own code,
     HAR 2026-12-22), without their values: [{id, name, description}]. */
  const getFlowVariables = async (orgId) => ((await hubFetch(`/variables/api/organizations/${encodeURIComponent(orgId)}/administration/variables`)) || []).filter((v) => v.type === "oneValuePerEnvironment").map(({ id, name, description }) => ({ id, name, description }));

  // ---------- Items ----------
  const getItemDefinition = (orgId, itemId) => hubFetch(`${item(orgId, itemId)}/designer`);
  /* A committed (older) version of an application or component, as the designer loads it when …/items/{item}/versions/{versionId} is open
     (seen in a HAR capture 2026-11-19: GET 200; the response body was not in the capture). */
  const getCommittedVersion = (orgId, itemId, versionId) => hubFetch(`${item(orgId, itemId)}/versions/${encodeURIComponent(versionId)}/committed`);
  /* Version number and time of item versions: body [{itemId, versionId}, …] (seen in a HAR capture 2026-11-19, called by the designer
     when a version is opened; read-only lookup, the response body was not in the capture). */
  const getVersionsBatch = (orgId, list) => hubFetch(`/version/api/v2/organization/${encodeURIComponent(orgId)}/versions/batch`, { json: list });
  /* Version history of an item, newest first, starting at versionId: {data: [versions as in versions/batch], nextVersionId (next page, or null)}.
     Taken from the Hub's own code (historyService.getHistory, max 30 per page; seen in the deployment page HAR 2026-11-19, not called there). */
  const getVersionHistory = (orgId, itemId, versionId, max = 30) =>
    hubFetch(`/version/api/v2/organization/${encodeURIComponent(orgId)}/item/${encodeURIComponent(itemId)}/version/${encodeURIComponent(versionId)}?max=${max}`);
  /* What is deployed where for a package: body {environments: [environment objects]} -> {packageName, products[], environments[{environmentId,
     environmentName, environmentType, order, deployments[{productId, productVersionId, assets[{assetId, assetVersion}]}]}]} (HAR 2026-11-19). */
  const getDeploymentOverview = (orgId, packageId, environments) => hubFetch(`${pkg(orgId, packageId)}/deploymentoverview`, { json: { environments } });
  const getModuleXml = (orgId, itemId, versionId) => hubFetch(`${item(orgId, itemId)}/designerXml/${encodeURIComponent(versionId)}`, { text: true });

  // ---------- Dependencies ----------
  const getProductConsistsOf = (orgId, packageId, productId) => hubFetch(`${pkg(orgId, packageId)}/products/${encodeURIComponent(productId)}/consists-of`);
  const getAssetConsistsOf = (orgId, assetId) => hubFetch(`${org(orgId)}/assets/${encodeURIComponent(assetId)}/consists-of`);

  // ---------- Portal pages (board service, HAR 2026-12-22) ----------
  /* A page's content: {containers: [{portlets: [{title, configuration (JSON text)}]}]}. pageId = the product id. */
  const getPortalPageContent = (orgId, envId, pageId) => hubFetch(`/board/api/v3/organizations/${encodeURIComponent(orgId)}/environments/${encodeURIComponent(envId)}/pages/${encodeURIComponent(pageId)}/content`);

  /* FlowScript source from the designerXml response: <Module><Name/><Source/></Module>, XML-escaped. */
  function moduleSourceFromXml(xml) {
    const body = String(xml).replace(/^﻿?\s*<\?xml[^>]*\?>/, "");
    try {
      const doc = new DOMParser().parseFromString(body, "application/xml");
      if (!doc.getElementsByTagName("parsererror").length) {
        const el = doc.getElementsByTagNameNS("*", "Source")[0];
        if (el) return el.textContent;
      }
    } catch (e) { /* fall through to the regex */ }
    const m = /<(?:\w+:)?Source[^>]*>([\s\S]*?)<\/(?:\w+:)?Source>/.exec(body);
    if (!m) return body;
    const t = document.createElement("textarea");
    t.innerHTML = m[1].replace(/^<!\[CDATA\[|\]\]>$/g, "");
    return t.value;
  }

  const api = { HubError, getWhoAmI, getUser, getEnvironments, getOrgUsers, getDeploymentOverview, getPackages, getPackageAssets, getProducts, getLibraryAssets, getFlowVariables, getItemDefinition, getCommittedVersion, getVersionsBatch, getVersionHistory, getModuleXml, getProductConsistsOf, getAssetConsistsOf, getPortalPageContent, moduleSourceFromXml };
  global.NovacuraHub = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
