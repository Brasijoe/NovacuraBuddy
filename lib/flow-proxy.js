(function (global) {
  // Flow proxy: lets Buddy reach IFS through an automation endpoint in Novacura Flow (which calls IFS with
  // the Flow IFS connector) for customers that grant no direct IFS access. Design: project files
  // ifs-projections/ifs-proxy-via-flow-design.md. NOTHING here is live-tested; the Flow side (modules,
  // dispatcher flow, automation) does not exist yet.
  //
  // Wire format: ONE envelope for every call.
  //   request  { op, args: "<JSON text>", etag?, page? }
  //   response { ok, status, error, etag, next, body: "<text>" }   (HTTP 200 from the automation always;
  //                                                                  the IFS status is inside)
  // The operation catalog below is the allowlist: an op maps to a fixed projection + path built from
  // validated arguments. There is no "path" argument, so the endpoint cannot be used for any other call.
  // The dispatcher flow must implement exactly this catalog (this file is its reference).

  const BASE = "/main/ifsapplications/projection/v1";
  const IDENT = /^[A-Za-z0-9_]+$/;

  const ident = (name) => (v) => {
    if (typeof v !== "string" || !IDENT.test(v)) throw new Error(`Argument ${name} must be letters, digits and underscores.`);
    return v;
  };
  const text = (name, max = 200) => (v) => {
    if (typeof v !== "string" || !v.length || v.length > max) throw new Error(`Argument ${name} must be text of 1-${max} characters.`);
    return v;
  };
  const lit = (v) => String(v).replace(/'/g, "''"); // OData string literal
  const enc = encodeURIComponent;

  const optional = (check) => (v) => (v == null ? undefined : check(v));
  const oneOf = (name, list) => (v) => { if (!list.includes(v)) throw new Error(`Argument ${name} must be one of ${list.join(", ")}.`); return v; };
  const restPath = (v) => {
    if (typeof v !== "string" || v.length < 2 || v.length > 4000 || !v.startsWith("/") || v.includes("..")) throw new Error("Argument path must be an IFS projection path starting with /.");
    return v;
  };

  /** Read-only operations (phase 1). `write: false` ones are served by the read endpoint only. */
  const OPS = {
    "ifs.version": { write: false, args: {}, path: () => `${BASE}/FndSettings.svc/FndSettingsSet?$filter=Parameter eq 'FEATURE_UPDATE' or Parameter eq 'SERVICE_UPDATE'&$select=Parameter,Value` },
    "projection.search": { write: false, args: { prefix: text("prefix", 100) }, path: (a) => `${BASE}/ProjectionExplorer.svc/ProjExplorerQuerySet?$filter=startswith(tolower(ProjectionName),'${lit(a.prefix.toLowerCase())}')&$select=ProjectionName,Component,ApiClass,Active` },
    "projection.byName": { write: false, args: { name: ident("name") }, path: (a) => `${BASE}/ProjectionExplorer.svc/ProjExplorerQuerySet?$filter=ProjectionName eq '${a.name}'` },
    "qr.get": { write: false, args: { id: (v) => { if (!Number.isInteger(v) || v < 0) throw new Error("Argument id must be a whole number."); return v; } }, path: (a) => `${BASE}/QuickReportHandling.svc/QuickReportSet(QuickReportId=${a.id})` },
    "flowdeps.routingAddresses": { write: false, args: {}, path: () => `${BASE}/RoutingAddressesHandling.svc/RoutingAddressSet` },
    "flowdeps.routingRules": { write: false, args: {}, path: () => `${BASE}/RoutingRulesHandling.svc/RoutingRuleSet` },
    "flowdeps.bpmnVersions": { write: false, args: {}, path: () => `${BASE}/WorkFlowBpmnHandling.svc/BpmnVersionSet` },
    "flowdeps.bpaDiagram": { write: false, args: { processKey: text("processKey", 100), version: text("version", 50) }, path: (a) => `${BASE}/WorkFlowBpmnHandling.svc/BpmnVersionSet(ProcessKey='${enc(a.processKey)}',Version='${enc(a.version)}')/BpaDiagram` },
    // Module version 2: the allowlisted generic call. The module itself decides which projections and methods are allowed.
    "rest": { write: true, args: { method: oneOf("method", ["GET", "POST", "PATCH"]), path: restPath, body: optional(text("body", 3000000)), etag: optional(text("etag", 300)), contentType: optional(text("contentType", 100)), accept: optional(text("accept", 200)), prefer: optional(text("prefer", 60)) }, path: (a) => a.path },
    "perm.metadata": { write: false, args: {}, path: () => `${BASE}/PermissionSetHandling.svc/$metadata` }
  };

  function validate(op, args) {
    const def = OPS[op];
    if (!def) throw new Error(`Operation ${op} is not allowed.`);
    const given = args || {};
    const extra = Object.keys(given).filter((k) => !(k in def.args));
    if (extra.length) throw new Error(`Operation ${op} does not take ${extra.join(", ")}.`);
    const clean = {};
    for (const [name, check] of Object.entries(def.args)) clean[name] = check(given[name]);
    return clean;
  }

  /** The IFS path an operation runs (what the Flow dispatcher builds); throws for anything off the list. */
  function pathFor(op, args) {
    const clean = validate(op, args);
    return OPS[op].path(clean);
  }

  const buildRequest = (op, args, extra = {}, { paging = false } = {}) => { validate(op, args); // The deployed flow takes exactly { op, args } (its start parameters). Extra fields, even null ones, make Flow answer 400 (live 2026-12-28).
    const req = { op, args: JSON.stringify(args || {}) };
    // etag and page are sent only when paging is switched on (client option): the deployed flow has no such parameters, so an installation
    // without the paging module update would answer 400. Paging comes with the module update.
    if (paging && extra.etag) req.etag = extra.etag;
    if (paging && extra.page) req.page = extra.page;
    return req; };

  function parseResponse(value) {
    let r = typeof value === "string" ? JSON.parse(value) : value;
    // The automation returns its result variable: { "Response": "<envelope as JSON text>" } (live, 2026-12-28).
    if (r && typeof r === "object" && typeof r.Response === "string") r = JSON.parse(r.Response);
    if (!r || typeof r !== "object" || typeof r.ok !== "boolean") throw new Error("The Flow proxy answered with something that is not an envelope.");
    return { ok: r.ok, status: r.status == null ? (r.ok ? 200 : 500) : r.status, error: r.error || null, etag: r.etag || null, next: r.next || null, body: r.body == null ? "" : String(r.body) };
  }

  /** Client for one proxy endpoint: { url, apiKey, keyHeader }. `fetchImpl` is injectable for tests. */
  function createFlowProxyClient({ url, apiKey, keyHeader = "x-api-key", fetchImpl, maxPages = 200, paging = false }) {
    if (!url || !/^https:\/\//i.test(url)) throw new Error("The Flow proxy endpoint must be an https URL.");
    if (!apiKey) throw new Error("Enter the API key of the Flow proxy endpoint first.");
    const doFetch = fetchImpl || ((...a) => fetch(...a));

    async function once(request) {
      const res = await doFetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", [keyHeader]: apiKey }, body: JSON.stringify(request) });
      if (res.status === 401 || res.status === 403) throw new Error(`The Flow proxy refused the API key (${res.status}).`);
      if (!res.ok) throw new Error(`The Flow proxy endpoint failed (${res.status})${await res.text().then((t) => (t ? ": " + t.slice(0, 300) : ""), () => "")}.`);
      return parseResponse(await res.text());
    }

    /** One operation; follows `next` pages and returns the pages' bodies in order. Throws on ok:false. */
    async function call(op, args, extra) {
      const pages = [];
      let page = (extra && extra.page) || null;
      for (let i = 0; i < maxPages; i++) {
        const r = await once(buildRequest(op, args, { ...extra, page }, { paging }));
        if (!r.ok) throw Object.assign(new Error(`IFS request failed (${op}, ${r.status})${r.error ? ": " + r.error : ""}`), { status: r.status, body: r.error || "" });
        pages.push(r);
        if (r.next && !paging) throw new Error(`The answer for ${op} comes in pages. Reading pages needs the next module update in Flow (the setup guide will offer it).`);
        if (!r.next) return { pages, body: pages.map((p) => p.body).join(""), etag: pages[0].etag };
        page = r.next;
      }
      throw new Error(`The Flow proxy returned more than ${maxPages} pages for ${op}.`);
    }

    /** JSON result of an OData list op, `value` arrays of all pages merged. */
    async function callJson(op, args) {
      const { pages } = await call(op, args);
      const parsed = pages.map((p) => (p.body ? JSON.parse(p.body) : {}));
      if (parsed.length === 1) return parsed[0];
      return { ...parsed[0], value: parsed.flatMap((p) => p.value || []) };
    }
    /** One "rest" call (module version 2): the answer as the IFS gave it, { ok, status, error, body }, never thrown on an IFS error status. */
    async function rest(args) {
      return once(buildRequest("rest", args));
    }
    return { call, callJson, rest };
  }

  /** A fetch that sends calls for one IFS through the Flow endpoint (module version 2 "rest"), so that the shared IFS client and
   *  every function that uses fetch needs no knowledge of the connection type. Calls outside the IFS projection paths are refused. */
  function createFlowFetch({ getClient }) {
    return async function flowFetch(url, init = {}) {
      const u = new URL(url);
      const path = u.pathname + u.search;
      if (!path.startsWith(BASE + "/")) throw Object.assign(new Error(`This IFS call (${u.pathname.split("?")[0]}) is not available through Flow.`), { code: "NOT_VIA_FLOW" });
      const headers = {};
      const raw = init.headers || {};
      for (const [k, v] of (typeof raw.entries === "function" ? raw.entries() : Object.entries(raw))) headers[String(k).toLowerCase()] = String(v);
      const method = String(init.method || "GET").toUpperCase();
      const args = { method, path: path.slice(BASE.length) };
      if (init.body != null && init.body !== "") args.body = typeof init.body === "string" ? init.body : String(init.body);
      if (headers["if-match"]) args.etag = headers["if-match"];
      if (headers["content-type"]) args.contentType = headers["content-type"];
      if (headers.accept) args.accept = headers.accept;
      if (headers.prefer) args.prefer = headers.prefer;
      let r;
      r = await (await getClient()).rest(args);
      const status = r.status >= 200 && r.status <= 599 ? r.status : (r.ok ? 200 : 502);
      if (!r.ok && r.status === 400 && /^Operation rest is not allowed/.test(r.error || "")) throw Object.assign(new Error("The NbIfsProxy module in Flow is older than this Buddy needs for this function. Update it in the setup guide (Settings > Flow connection)."), { code: "NEEDS_MODULE_UPDATE" });
      if (!r.ok && r.status === 400 && /is not allowed\.$/.test(r.error || "")) throw Object.assign(new Error(`This IFS call (${method} ${u.pathname.split("?")[0]}) is not allowed through the Flow endpoint.`), { code: "NOT_VIA_FLOW" });
      const text = r.ok ? r.body : (r.error || "");
      const noBody = status === 204 || status === 205 || status === 304;
      return new Response(noBody ? null : text, { status });
    };
  }

  /** The IFS address (origin) that answered, read from the "@odata.context" of an OData answer; null when absent. */
  function ifsOriginOf(body) {
    const ctx = body && typeof body === "object" ? body["@odata.context"] : null;
    if (typeof ctx !== "string") return null;
    try { const u = new URL(ctx); return /^https?:$/.test(u.protocol) ? u.origin : null; } catch { return null; }
  }

  const api = { OPS, validate, pathFor, buildRequest, parseResponse, createFlowProxyClient, createFlowFetch, ifsOriginOf };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof global !== "undefined") global.FlowProxy = api;
})(typeof window !== "undefined" ? window : globalThis);
