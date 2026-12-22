(function (global) {
  // Which IFS projections the Custom LU generator calls, so the Permission Check can compare them
  // with the grants of the IAM client user the extension signs in with. Pure functions.
  const req = (path, name) => (typeof require === "function" ? require(path) : global[name]);
  const CustomLuModel = req("./custom-lu-model.js", "CustomLuModel");

  /** The projections the LU generator needs for this deploy -> [{ projection, access, via: [..] }]
   *  (the shape Permission Check compares). `access` is "write" when the generator sends
   *  POST/PATCH/DELETE to it. Options: lus (as deployed), permissionSetIds (grants are written),
   *  withModule (a Flow module is generated from the LU projections). A Custom LU's own projection
   *  is only called when row data is inserted or a module is generated. */
  function requiredProjections({ lus = [], permissionSetIds = [], withModule = false } = {}) {
    const rows = [
      { projection: "EntityConfigHandling", known: true, access: "write", via: ["Create/approve/publish LU and attributes, list and read LUs"] },
      { projection: "PermissionSetHandling", known: true, access: permissionSetIds.length ? "write" : "read", via: [permissionSetIds.length ? "Permission set list, grant LU projection to permission sets" : "Permission set list, the permission check itself"] },
      { projection: "ProjectionExplorer", known: true, access: "read", via: ["Look up projections (existence check" + (withModule ? ", module code generation" : "") + ")"] }
    ];
    rows.push({ projection: "DEFINE SQL", system: true, access: "write", via: ["Create LU (IFS refuses with ORA-20105 NOSYSPRIV without it)"] });
    for (const lu of lus) {
      const name = String(lu && lu.name || "").trim();
      if (!name) continue;
      const hasRows = Array.isArray(lu.rows) && lu.rows.length > 0;
      if (!hasRows && !withModule) continue;
      rows.push({
        projection: CustomLuModel.projectionName(name),
        access: hasRows ? "write" : "read",
        via: [hasRows ? `Insert ${lu.rows.length} row(s) into ${name}` : `Read ${name} for the Flow module`],
        createdByDeploy: true
      });
    }
    return rows;
  }

  /** Decodes the payload of a JWT access token; {} when it is not one. */
  function tokenClaims(token) {
    try {
      const part = String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      return JSON.parse(decodeURIComponent(escape(atob(part + "=".repeat((4 - (part.length % 4)) % 4)))));
    } catch { return {}; }
  }

  /** Names the IFS user behind the token could have: claim values, with Keycloak's
   *  "service-account-" prefix stripped as an extra spelling. Order = how likely. */
  function userCandidates(claims, clientId) {
    const raw = [claims.preferred_username, claims.username, claims.client_id, claims.clientId, claims.azp, clientId, claims.sub, claims.email].filter((v) => typeof v === "string" && v);
    const out = [];
    for (const v of raw) for (const c of [v, v.replace(/^service-account-/i, "")]) if (!out.some((o) => o.toLowerCase() === c.toLowerCase())) out.push(c);
    return out;
  }

  /** The IFS user (from `users` [{ id }]) that one of the candidates names, case-insensitive; null if none. */
  function matchUser(candidates, users) {
    const byLower = new Map(users.map((u) => [String(u.id).toLowerCase(), u.id]));
    for (const c of candidates) if (byLower.has(c.toLowerCase())) return byLower.get(c.toLowerCase());
    return null;
  }

  const api = { requiredProjections, tokenClaims, userCandidates, matchUser };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof global !== "undefined") global.LuPermissions = api;
})(typeof window !== "undefined" ? window : globalThis);
