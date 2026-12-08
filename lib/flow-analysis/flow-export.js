/* A flow with everything it uses, as a set of files for a zip: the same folder layout as the download of novacura_analysis.py
 * (and test/fixtures): <App>/<App>.json, <App>/<Component>/<Component>.json, <App>/<Module>/<Module>.flowscript, nested as used.
 * Input: a tree node {name, type, id, def, source, children, error} as built by lib/tree.js (current version) or by the panel
 * for an older version. Also writes export-info.json at the top with the ids and versions of every file. */
(function (global) {
  "use strict";
  const safe = (name) => String(name || "item").replace(/[\\/:*?"<>|\x00-\x1f]+/g, "_").replace(/^[\s.]+|[\s.]+$/g, "").slice(0, 100) || "item";

  function filesFromTree(top, info = {}) {
    const files = {}, list = [];
    (function add(node, dir) {
      const name = safe(node.name), folder = dir ? `${dir}/${name}` : name;
      let file = null;
      if (node.def) { file = `${folder}/${name}.json`; files[file] = JSON.stringify(node.def, null, 2); }
      else if (typeof node.source === "string") { file = `${folder}/${name}.flowscript`; files[file] = node.source; }
      list.push({ path: file || folder, name: node.name, type: node.type, id: node.id || null, version: node.version || (node.def && node.def.headVersionId) || null, ...(node.error ? { error: node.error } : {}) });
      const used = new Set();
      for (const c of node.children || []) { // two children with the same name get (2), (3) …
        let n = safe(c.name), i = 2;
        while (used.has(n.toLowerCase())) n = `${safe(c.name)} (${i++})`;
        used.add(n.toLowerCase());
        add({ ...c, name: n === safe(c.name) ? c.name : n }, folder);
      }
    })(top, "");
    files["export-info.json"] = JSON.stringify({ ...info, flow: top.name, type: top.type, exportedAt: new Date().toISOString(), files: list }, null, 2);
    return files;
  }

  const api = { filesFromTree, safe };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.NovacuraFlowExport = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
