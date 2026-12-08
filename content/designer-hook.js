/* Runs in the Hub designer page itself (MAIN world, before the designer starts) so the side panel can show a step without reloading.
 * The designer draws on a canvas; its own service has scrollToStep(id), selectStep(id) and setPath(subFlowPath) (the calls behind its
 * step links). To reach that service, this script notes Angular's internal list of views when the page creates it (the first Map that is
 * given an Angular view), then looks through the views for an object with those three functions. Nothing else on the page is changed;
 * Map.prototype.set is restored as soon as the list is found, or after 60 s. window.__ncFlowAnalysis.goto(stepId, path) returns true when
 * the designer moved to the step, false when it could not (the panel then falls back to the step link). */
(function () {
  "use strict";
  if (window.__ncFlowAnalysis) return;
  const origSet = Map.prototype.set;
  let views = null;
  const isView = (k, v) => typeof k === "number" && Array.isArray(v) && v.length >= 28 && v[1] && typeof v[1] === "object" && "blueprint" in v[1];
  Map.prototype.set = function (k, v) {
    if (!views && isView(k, v)) { views = this; Map.prototype.set = origSet; }
    return origSet.call(this, k, v);
  };
  setTimeout(() => { if (Map.prototype.set !== origSet) Map.prototype.set = origSet; }, 60000);

  const isDesigner = (o) => o && typeof o === "object" && typeof o.scrollToStep === "function" && typeof o.selectStep === "function" && typeof o.setPath === "function";
  let found = null;
  function designer() {
    if (found && found.currentEditor !== undefined) return found;
    if (!views) return null;
    for (const view of views.values()) {
      for (let i = 8; i < view.length; i++) {
        const o = view[i];
        if (i > 8 && i < 28) continue; // view header slots
        if (!o || typeof o !== "object" || Array.isArray(o) || o instanceof Node) continue;
        if (isDesigner(o)) return (found = o);
        for (const v of Object.values(o)) if (isDesigner(v)) return (found = v);
      }
    }
    return null;
  }

  window.__ncFlowAnalysis = {
    goto(stepId, path) {
      try {
        const d = designer();
        if (!d) return false;
        try { d.setPath(Array.isArray(path) ? path : []); } catch (e) { /* already there */ }
        d.scrollToStep(stepId);
        d.selectStep(stepId);
        return true;
      } catch (e) {
        return false;
      }
    },
  };
})();
