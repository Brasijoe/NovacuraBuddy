// Flow package page (build.novacura.com, #/organization/{org}/applications/package/{package}):
// regroups the expanded "Local Assets" grid into foldable sections (Endpoints, Fragments,
// Modules, Not used) or a hierarchy (apps, pages and automations on top, what they use below).
// Display only: Flow's own list stays in the page, hidden, and our cards forward clicks to it.
// Nothing is written to Flow; who uses what comes from the read-only used-by lookup
// (lib/asset-groups.js, asked of the background). A switch on the grid goes back to Flow's own list.
(() => {
  if (window.__nbAssetGroups) return;
  window.__nbAssetGroups = true;
  const ROUTE = /\/organization\/([^/]+)\/applications\/package\/([^/?#]+)/;
  const state = { mode: "grouped", off: false, key: null, data: null, loading: false, error: null, sig: null, folded: {} };
  const MODES = [["grouped", "Grouped"], ["tree", "Tree"], ["native", "Flow list"]];

  const css = `
.nb-ag{padding:2px 2px 16px;font-family:inherit}
.nb-ag-bar{display:flex;align-items:center;gap:12px;margin:0 0 10px;flex-wrap:wrap}
.nb-ag-seg{display:inline-flex;border:1px solid #0c65f4;border-radius:8px;overflow:hidden}
.nb-ag-seg button{border:0;background:transparent;color:#0c65f4;padding:4px 12px;cursor:pointer;font:inherit;font-size:12px}
.nb-ag-seg button.on{background:#0c65f4;color:#fff}
.nb-ag-note{color:#6b7280;font-size:12px}
.nb-ag-sec{margin:0 0 14px}
.nb-ag-sec::before{content:"";display:block;height:3px;border-radius:2px;background:var(--c,#c8ccd6)}
.nb-ag-sh{display:flex;align-items:center;gap:10px;padding:6px 2px;cursor:pointer;user-select:none}
.nb-ag-sh .t{font-weight:600}.nb-ag-sh .d{color:#6b7280;font-size:12px}.nb-ag-chev{color:#0c65f4;transition:transform .15s;font-size:11px}
.nb-ag-cnt{background:#e4ecfd;color:#0c65f4;border-radius:10px;padding:1px 9px;font-size:12px}
.nb-ag-sec.closed .nb-ag-grid{display:none}.nb-ag-sec.closed .nb-ag-chev{transform:rotate(-90deg)}
.nb-ag-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px;margin-top:6px}
.nb-ag-card{position:relative;cursor:pointer}.nb-ag-card app-asset-card{display:block}
.nb-ag-card nc-menu-trigger-button{display:none!important}
.nb-ag-badge{position:absolute;top:8px;right:8px;font-size:11px;border-radius:8px;padding:1px 7px;background:#e4ecfd;color:#0c65f4;pointer-events:none;z-index:2}
.nb-ag-badge.g{background:#eef1f6;color:#6b7280}
.nb-ag-tree{background:var(--nb-bg,#fff);border:1px solid #dde3ee;border-radius:10px;padding:10px 14px}
.nb-ag-nd{margin-left:22px;border-left:1px solid #d5dbe8;padding-left:10px}.nb-ag-tree>.nb-ag-nd{margin-left:0;border:0;padding:0}
.nb-ag-row{display:flex;align-items:center;gap:8px;padding:5px 4px;cursor:pointer;border-radius:6px;user-select:none}.nb-ag-row:hover{background:#f0f4fc}
.nb-ag-row .ch{width:14px;color:#0c65f4;font-size:11px;transition:transform .15s}.nb-ag-row.leaf .ch{visibility:hidden}
.nb-ag-nd.closed>.nb-ag-kids{display:none}.nb-ag-nd.closed>.nb-ag-row .ch{transform:rotate(-90deg)}
.nb-ag-prod>.nb-ag-row{opacity:.55}.nb-ag-tag{font-size:11px;border-radius:8px;padding:1px 7px;background:#eef1f6;color:#6b7280}
.nb-ag-tag.rep{background:#fff3d6;color:#8a5a00}.nb-ag-ic{width:22px;height:22px;display:inline-flex;flex:none}.nb-ag-ic>*{transform:scale(.7);transform-origin:left center}
.nb-ag-tools{display:flex;gap:8px;margin:0 0 8px}.nb-ag-tools button{border:1px solid #dde3ee;background:transparent;border-radius:6px;padding:3px 10px;cursor:pointer;font:inherit;font-size:12px}
.nb-ag-msg{color:#6b7280;padding:8px 2px}`;
  const style = document.createElement("style");
  style.textContent = css;
  document.documentElement.appendChild(style);

  const store = chrome.storage.local;
  store.get(["agOff", "agMode"]).then((r) => { state.off = !!r.agOff; state.mode = r.agMode || "grouped"; schedule(); });
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== "local") return;
    if (c.agOff) state.off = !!c.agOff.newValue;
    if (c.agMode) state.mode = c.agMode.newValue || "grouped";
    state.sig = null; schedule();
  });

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const nameOf = (card) => { const t = card.querySelector(".novacura-card-text > span:not(.novacura-card-description)"); return ((t && t.textContent) || "").trim(); };

  function nativeCards(sc) {
    return [...sc.querySelectorAll("app-asset-card")].map((card) => ({ card, name: nameOf(card) }));
  }

  function ensureHost(sc) {
    let host = sc.parentElement.querySelector(":scope > .nb-ag");
    if (!host) { host = el("div", "nb-ag"); sc.insertAdjacentElement("afterend", host); }
    return host;
  }

  function bar(sc, shown) {
    const b = el("div", "nb-ag-bar");
    const seg = el("div", "nb-ag-seg");
    for (const [m, label] of MODES) {
      const btn = el("button", state.mode === m ? "on" : "", label);
      btn.onclick = () => { state.mode = m; store.set({ agMode: m }); state.sig = null; schedule(); };
      seg.appendChild(btn);
    }
    b.appendChild(seg);
    const note = el("span", "nb-ag-note", state.loading ? "Reading who uses what ..." : state.error ? `Could not read the users (${state.error}). Showing Flow's own list.` : `${shown} assets. Display only, nothing is saved to Flow.`);
    b.appendChild(note);
    return b;
  }

  function forward(card) {
    const target = card.querySelector(".novacura-item-card") || card;
    target.click();
  }

  function cardFor(entry, badge) {
    const wrap = el("div", "nb-ag-card");
    wrap.appendChild(entry.card.cloneNode(true));
    if (badge) wrap.appendChild(el("span", "nb-ag-badge" + (badge.grey ? " g" : ""), badge.text));
    wrap.onclick = (e) => { e.preventDefault(); e.stopPropagation(); forward(entry.card); };
    return wrap;
  }

  function renderGrouped(host, entries) {
    const byName = new Map(entries.map((e) => [e.name, e]));
    const colors = { endpoints: "#0c65f4", fragments: "#5fd0ff", modules: "#b36bff", unused: "#c8ccd6" };
    const placed = new Set();
    for (const sec of AssetGroups.build(state.data)) {
      const items = sec.items.map((i) => ({ i, e: byName.get(i.name) })).filter((x) => x.e && !placed.has(x.e));
      items.forEach((x) => placed.add(x.e));
      if (!items.length) continue;
      const s = el("div", "nb-ag-sec" + (state.folded[sec.key] ? " closed" : ""));
      s.style.setProperty("--c", colors[sec.key]);
      const h = el("div", "nb-ag-sh");
      h.append(el("span", "nb-ag-chev", "▼"), el("span", "t", sec.title), el("span", "nb-ag-cnt", String(items.length)), el("span", "d", sec.hint));
      h.onclick = () => { s.classList.toggle("closed"); state.folded[sec.key] = s.classList.contains("closed"); };
      const grid = el("div", "nb-ag-grid");
      for (const { i, e } of items) {
        let badge = null;
        if (sec.key === "endpoints" && i.usedByFlows) badge = { text: `also used by ${i.usedByFlows}` };
        else if (sec.key === "fragments") badge = { text: `used by ${i.usedByFlows}` };
        else if (sec.key === "modules" && i.unused) badge = { text: "not used", grey: true };
        grid.appendChild(cardFor(e, badge));
      }
      s.append(h, grid);
      host.appendChild(s);
    }
    const rest = entries.filter((e) => !placed.has(e)); // cards the lookup does not know (new, other kind)
    if (rest.length) {
      const s = el("div", "nb-ag-sec"); const h = el("div", "nb-ag-sh");
      h.append(el("span", "t", "Other"), el("span", "nb-ag-cnt", String(rest.length)));
      const grid = el("div", "nb-ag-grid"); rest.forEach((e) => grid.appendChild(cardFor(e)));
      s.append(h, grid); host.appendChild(s);
    }
  }

  function renderTree(host, entries) {
    const byName = new Map(entries.map((e) => [e.name, e]));
    const t = AssetGroups.tree(state.data);
    const counts = new Map();
    const count = (n) => { counts.set(n.id, (counts.get(n.id) || 0) + 1); n.children.forEach(count); };
    t.roots.forEach((r) => r.children.forEach(count)); t.orphans.forEach(count);
    const mk = (n, product) => {
      const nd = el("div", "nb-ag-nd" + (product ? " nb-ag-prod" : ""));
      const row = el("div", "nb-ag-row" + (n.children.length ? "" : " leaf"));
      row.append(el("span", "ch", "▼"));
      const native = byName.get(n.name);
      const icon = native && native.card.querySelector(".asset-icon");
      if (icon) { const ic = el("span", "nb-ag-ic"); ic.appendChild(icon.cloneNode(true)); row.appendChild(ic); }
      row.appendChild(el("span", "", n.name));
      if (product && n.type) row.appendChild(el("span", "nb-ag-tag", n.type));
      if (!product && counts.get(n.id) > 1) row.appendChild(el("span", "nb-ag-tag rep", `in ${counts.get(n.id)} places`));
      row.onclick = (e) => { if (n.children.length) nd.classList.toggle("closed"); else if (native) forward(native.card); e.stopPropagation(); };
      if (native && n.children.length) { const open = el("span", "nb-ag-tag", "open"); open.onclick = (e) => { e.stopPropagation(); forward(native.card); }; row.appendChild(open); }
      const kids = el("div", "nb-ag-kids");
      n.children.forEach((c) => kids.appendChild(mk(c, false)));
      nd.append(row, kids);
      return nd;
    };
    const tools = el("div", "nb-ag-tools");
    const all = (open) => host.querySelectorAll(".nb-ag-nd").forEach((n) => n.classList.toggle("closed", !open));
    const b1 = el("button", "", "Expand all"), b2 = el("button", "", "Collapse all");
    b1.onclick = () => all(true); b2.onclick = () => all(false);
    tools.append(b1, b2);
    const wrap = el("div", "nb-ag-tree");
    t.roots.forEach((r) => wrap.appendChild(mk(r, true)));
    t.orphans.forEach((o) => wrap.appendChild(mk(o, false)));
    if (t.unused.length) {
      const nd = el("div", "nb-ag-nd"); const row = el("div", "nb-ag-row");
      row.append(el("span", "ch", "▼"), el("b", "", "Not used"), el("span", "nb-ag-cnt", String(t.unused.length)));
      row.onclick = () => nd.classList.toggle("closed");
      const kids = el("div", "nb-ag-kids");
      t.unused.forEach((a) => kids.appendChild(mk({ id: a.id, name: a.name, type: a.type, children: [] }, false)));
      nd.append(row, kids); wrap.appendChild(nd);
    }
    host.append(tools, wrap);
  }

  async function load(route) {
    state.loading = true; state.error = null; state.sig = null;
    try {
      const res = await chrome.runtime.sendMessage({ type: "AG_LOAD", orgId: route[1], packageId: route[2] });
      if (!res || !res.ok) throw new Error((res && res.error) || "no answer");
      state.data = res.data;
    } catch (e) { state.error = String(e.message || e).slice(0, 80); state.data = null; }
    state.loading = false; state.sig = null; schedule();
  }

  function sync() {
    const route = ROUTE.exec(location.hash || "");
    const sc = route && document.querySelector(".asset-overview.expanded .scroll-content");
    const old = document.querySelector(".nb-ag");
    if (!sc || state.off) {
      if (old) old.remove();
      if (sc) sc.style.display = "";
      return;
    }
    const key = `${route[1]}/${route[2]}`;
    if (state.key !== key) { state.key = key; state.data = null; state.error = null; state.folded = {}; state.sig = null; load(route); }
    const entries = nativeCards(sc);
    const sig = [state.mode, state.loading, !!state.data, state.error, entries.map((e) => e.name).join("|")].join("#");
    const host = ensureHost(sc);
    if (sig === state.sig) return;
    state.sig = sig;
    host.replaceChildren(bar(sc, entries.length));
    const native = state.mode === "native" || !state.data;
    sc.style.display = native ? "" : "none";
    if (native) return;
    if (state.mode === "tree") renderTree(host, entries); else renderGrouped(host, entries);
  }

  let timer = null;
  function schedule() { clearTimeout(timer); timer = setTimeout(sync, 150); }
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  window.addEventListener("hashchange", schedule);
  schedule();
})();
