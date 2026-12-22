/* What the Hub tab shows, from its address (from the Flow Analysis extension's lib/hub-context.js):
   designer   https://build.novacura.com/admin/design/designer/organizations/{org}/items/{item}   -> {kind: "item", org, item}
   older version  …/items/{item}/versions/{versionId}                                          -> {kind: "item", org, item, version}
   package    https://build.novacura.com/#/organization/{org}/applications/package/{package}     -> {kind: "package", org, package}
   (also the package's deployment page …/applications/deploy/{package})
   flow variables (the Variables page)  …/#/organization/{org}/variables                     -> {kind: "org", org, page: "variables"}
   other organisation pages  https://build.novacura.com/#/organization/{org}/…                   -> {kind: "org", org}
   Anything else: null. Used by the background page (FLOW_CONTEXT) for the Flow Analysis tab. */
function hubContext(href) {
  let u;
  try { u = new URL(href); } catch (e) { return null; }
  if (u.host !== "build.novacura.com") return null;
  const route = u.pathname + (u.hash.startsWith("#") ? u.hash.slice(1) : "");
  const d = decodeURIComponent;
  let m = /\/designer\/organizations\/([^/?#]+)\/items\/([^/?#]+)(?:\/versions\/([^/?#]+))?/.exec(route);
  if (m) return m[3] ? { kind: "item", org: d(m[1]), item: d(m[2]), version: d(m[3]) } : { kind: "item", org: d(m[1]), item: d(m[2]) };
  m = /\/organi[sz]ations?\/([^/?#]+)(?:\/applications\/(?:packages?|deploy)\/([^/?#]+))?/.exec(route);
  if (!m) return null;
  if (/\/organi[sz]ations?\/[^/?#]+\/variables(?:[/?#]|$)/.test(route)) return { kind: "org", org: d(m[1]), page: "variables" };
  return m[2] ? { kind: "package", org: d(m[1]), package: d(m[2]) } : { kind: "org", org: d(m[1]) };
}
