/* ============================================================
   Module Batch — adds an OData $batch helper (BatchCall) to the
   FlowScript module generated for one IFS projection, so a flow
   can send several reads/writes to the projection in ONE call.

   The generated module is left untouched; the helper is appended
   after it and reuses its private PostResponse / MergeHeaders /
   Header (so base URL, auth and headers come from the connector
   exactly like every other call of the module).
   ============================================================ */
(function (global) {
  /** The service name of a module's `#importSource("…/Name.svc")` header, or null. */
  function serviceName(code) {
    const m = /#importSource\("[^"]*?\/([A-Za-z0-9_]+)\.svc[^"]*"\)/.exec(String(code || ""));
    return m ? m[1] : null;
  }

  function hasBatchCall(code) {
    return /\b(?:function\s+BatchCall|type\s+BatchRequest|type\s+BatchResponse)\b/.test(String(code || ""));
  }

  function batchBlock(svc) {
    return `
/* ---------- Batch calls (added by Novacura Buddy) ---------- */

type BatchRequest = {
    method: text,
    url: text,
    body: text? = null,
}

type BatchResponse = {
    statusCode: number,
    body: text,
}

private function batchHttpPart(r: BatchRequest): text {
    let nl = chr(13) & chr(10);
    let head = \`Content-Type: application/http{nl}Content-Transfer-Encoding: binary{nl}{nl}{upper(r.method)} {r.url} HTTP/1.1{nl}Accept: application/json{nl}\`;
    return case when r.body is text then \`{head}Content-Type: application/json{nl}{nl}{r.body}{nl}\`
                else \`{head}{nl}\` end;
}

private function batchChangeset(rs: BatchRequest*): text {
    let nl = chr(13) & chr(10);
    return \`--nc_batch{nl}Content-Type: multipart/mixed; boundary=nc_changeset{nl}{nl}\` & rs.map(r => \`--nc_changeset{nl}{batchHttpPart(r)}\`).join("") & \`--nc_changeset--{nl}\`;
}

private function batchBodyOf(part: text): text {
    let nl = chr(13) & chr(10);
    let afterHeaders = split(part, nl & nl).skip(1).join(nl & nl);
    return trim(split(afterHeaders, nl & "--").first());
}

/** Sends several requests to this projection in ONE OData $batch call.
 *  url is relative to the service root, e.g. \`SomeSet?$top=5\` or \`SomeSet(Objkey='X')\`.
 *  GET requests run independently. Other requests (POST/PATCH/DELETE) each run in their own changeset;
 *  with atomic = true they share ONE changeset instead, so they all succeed or are all rolled back.
 *  Requests are sent GETs first, then the changes. Returns one BatchResponse per request, in that order
 *  (statusCode and the JSON text body; use JSON.deserialize on the body). */
function BatchCall(requests: BatchRequest*, atomic: boolean = false, headers: Header* = []): BatchResponse* {
    let nl = chr(13) & chr(10);
    let reads = requests.filter(r => upper(r.method) == "GET");
    let writes = requests.filter(r => upper(r.method) != "GET");
    let readParts = reads.map(r => \`--nc_batch{nl}{batchHttpPart(r)}\`);
    let writeParts = case when atomic then (case when count(writes) > 0 then [batchChangeset(writes)] else [] end)
                          else writes.map(r => batchChangeset([r])) end;
    let body = (readParts & writeParts).join("") & \`--nc_batch--{nl}\`;
    let responseText = PostResponse(\`/${svc}.svc/$batch\`, body, MergeHeaders([{ Name: "Content-Type", Value: "multipart/mixed; boundary=nc_batch" }], headers));
    return split(responseText, "HTTP/1.1 ").skip(1).map(c => { statusCode: val(left(c, 3)), body: batchBodyOf(c) }).eval();
}
`;
  }

  /** Appends the batch helper to a generated module (no-op without a `.svc` import header or if already there). */
  function addBatchCall(code) {
    const text = String(code || "");
    const svc = serviceName(text);
    if (!svc || hasBatchCall(text)) return text;
    return text.replace(/\s*$/, "\n") + batchBlock(svc);
  }

  const api = { addBatchCall, serviceName, hasBatchCall };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof global !== "undefined") global.ModuleBatch = api;
})(typeof window !== "undefined" ? window : globalThis);
