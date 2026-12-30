// Flow package page (build.novacura.com, #/organization/{org}/applications/package/{package}):
// regroups the "Local Assets" grid (the narrow panel and the expanded one) into foldable sections (Endpoints, Fragments,
// Modules, Not used) or a hierarchy (apps, pages and automations on top, what they use below).
// Display only: Flow's own list stays in the page (laid out, invisible), and our cards forward
// clicks to it. The list is virtual (only the cards in view exist), so the assets come from the
// lookup, and a click scrolls Flow's list until the card is there.
// Nothing is written to Flow; who uses what comes from the read-only used-by lookup
// (lib/asset-groups.js, asked of the background). A switch on the grid goes back to Flow's own list.
(() => {
  if (window.__nbAssetGroups) return;
  window.__nbAssetGroups = true;
  const ROUTE = /\/organization\/([^/]+)\/applications\/package\/([^/?#]+)/;
  const state = { mode: "grouped", modeNarrow: "native", narrow: false, off: false, key: null, data: null, loading: false, error: null, sig: null, folded: {} };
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
.nb-ag-msg{color:#6b7280;padding:8px 2px}
.nb-ag{box-sizing:border-box;overflow:auto;position:fixed;z-index:999;background:#fff}
.nb-ag-hidden{visibility:hidden!important;pointer-events:none!important}
.nb-ag-gen{background:var(--nb-card,#fff);border:1px solid #dde3ee;border-radius:10px;padding:12px 14px;min-height:64px;box-sizing:border-box}
.nb-ag-gen:hover{border-color:#0c65f4}.nb-ag-gen b{display:block;font-size:13px;word-break:break-word}.nb-ag-gen small{color:#6b7280;display:block;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.nb-ag-gen .dot{display:inline-block;width:14px;height:14px;border-radius:50%;margin-bottom:6px;background:#9aa0ad}.nb-ag-gen .dot.module{background:#b36bff}
.nb-ag.narrow .nb-ag-grid{grid-template-columns:1fr;gap:6px}.nb-ag.narrow .nb-ag-gen{min-height:0;padding:7px 10px;display:flex;align-items:center;gap:8px}
.nb-ag.narrow .nb-ag-gen .dot{margin:0;flex:none}.nb-ag.narrow .nb-ag-gen small{display:none}.nb-ag.narrow .nb-ag-sh .d{display:none}.nb-ag.narrow .nb-ag-bar{gap:6px}.nb-ag.narrow .nb-ag-nd{margin-left:10px;padding-left:6px}.nb-ag.narrow .nb-ag-tree{padding:6px}
.nb-ag.narrow .nb-ag-ic{display:none}.nb-ag.narrow .nb-ag-row{gap:5px;padding:4px 2px}.nb-ag-row .nm{min-width:0;white-space:normal;overflow-wrap:anywhere;line-height:1.3}.nb-ag-row{align-items:flex-start}.nb-ag-row .ch,.nb-ag-row .nb-ag-ic{margin-top:2px}.nb-ag-row .nb-ag-tag{margin-top:1px}.nb-ag-tag{flex:none}.nb-ag.narrow .nb-ag-badge{display:none}.nb-ag-card.unused .nb-ag-gen b{opacity:.55}
.nb-ag-grid{grid-auto-rows:76px}.nb-ag-card{height:76px;overflow:hidden}.nb-ag-card>app-asset-card,.nb-ag-card .novacura-item-card{height:100%;box-sizing:border-box}
.nb-ag-card .novacura-item-card{display:flex;align-items:center}.nb-ag-card .novacura-card-text{text-align:center;display:flex;flex-direction:column;justify-content:center;align-items:center;width:100%}
.nb-ag-card .novacura-card-text>span{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;white-space:normal;overflow-wrap:anywhere;line-height:1.3;max-height:2.6em}
.nb-ag-card .novacura-card-description{-webkit-line-clamp:1!important}
.nb-ag-gen{height:100%;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}.nb-ag-gen>div{width:100%}.nb-ag-gen .dot{margin:0 0 4px}
.nb-ag-gen b{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;line-height:1.3}
.nb-ag.narrow .nb-ag-grid{grid-auto-rows:44px}.nb-ag.narrow .nb-ag-card{height:44px}.nb-ag.narrow .nb-ag-gen{flex-direction:row;justify-content:flex-start;text-align:left}.nb-ag.narrow .nb-ag-gen>div{width:auto;min-width:0}
.nb-ag-row{align-items:center;min-height:calc(2.6em + 10px)}.nb-ag-row .ch,.nb-ag-row .nb-ag-ic,.nb-ag-row .nb-ag-tag{margin-top:0}
.nb-ag-row .nb-ag-tag{box-sizing:border-box;width:92px;height:30px;padding:0 6px;display:flex;align-items:center;justify-content:center;text-align:center;line-height:1.15;overflow:hidden;overflow-wrap:anywhere}
.nb-ag-row .nb-ag-tag>*,.nb-ag-row .nb-ag-tag{-webkit-line-clamp:2}.nb-ag.narrow .nb-ag-row .nb-ag-tag{width:44px;height:26px;font-size:10px}
.nb-ag-badge{box-sizing:border-box;width:92px;height:30px;display:flex;align-items:center;justify-content:center;text-align:center;line-height:1.15;overflow:hidden}
.nb-ag-row .nm{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;max-height:2.6em}`;
  const style = document.createElement("style");
  style.textContent = css;
  document.documentElement.appendChild(style);

  const store = chrome.storage.local;
  store.get(["agOff", "agMode", "agModeNarrow"]).then((r) => { state.off = !!r.agOff; state.mode = r.agMode || "grouped"; state.modeNarrow = r.agModeNarrow === "grouped" ? "grouped" : "native"; schedule(); });
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== "local") return;
    if (c.agOff) state.off = !!c.agOff.newValue;
    if (c.agMode) state.mode = c.agMode.newValue || "grouped";
    if (c.agModeNarrow) state.modeNarrow = c.agModeNarrow.newValue === "grouped" ? "grouped" : "native";
    state.sig = null; schedule();
  });

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const nameOf = (card) => { const t = card.querySelector(".novacura-card-text > span:not(.novacura-card-description)"); return ((t && t.textContent) || "").trim(); };

  function nativeCards(sc) {
    return [...sc.querySelectorAll("app-asset-card")].map((card) => ({ card, name: nameOf(card) }));
  }

  // Our view is a layer on the page body, laid over Flow's list (which stays laid out and keeps
  // rendering, only invisible): Flow's own framework removes foreign nodes from its list area,
  // so nothing of ours lives in there. The selector is the top row of the layer, so it never moves.
  const BAR_GAP = 8;
  function ensureHost() {
    let host = document.querySelector("body > .nb-ag");
    if (!host) { host = el("div", "nb-ag"); document.body.appendChild(host); }
    return host;
  }
  // The list's own box, without the space we may have pushed it down by (Flow list view).
  function frame(viewport) {
    const r = viewport.getBoundingClientRect(), m = parseFloat(viewport.style.marginTop) || 0;
    return { top: r.top - m, left: r.left, width: r.width, height: r.height + m };
  }
  function bg(viewport) {
    for (let e = viewport; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) return c; }
    return "#fff";
  }
  function place(host, viewport, native) {
    const f = frame(viewport);
    host.style.left = f.left + "px"; host.style.width = f.width + "px"; host.style.top = f.top + "px";
    host.style.background = bg(viewport);
    if (native) { // only the selector row; Flow's list moves down below it
      const h = host.firstElementChild ? host.firstElementChild.offsetHeight + BAR_GAP : 0;
      host.style.height = "auto"; host.style.overflow = "visible";
      viewport.style.marginTop = h + "px";
      viewport.dataset.nbCut = String(h); viewport.style.maxHeight = Math.max(100, f.height - h) + "px";
    } else {
      host.style.height = f.height + "px"; host.style.overflow = "auto";
      viewport.style.marginTop = ""; viewport.style.maxHeight = ""; delete viewport.dataset.nbCut;
    }
  }
  function release(viewport) { if (viewport) { viewport.classList.remove("nb-ag-hidden"); viewport.style.marginTop = ""; viewport.style.maxHeight = ""; delete viewport.dataset.nbCut; } }

  const curMode = () => (state.narrow ? state.modeNarrow : state.mode);

  function bar(sc, shown) {
    const b = el("div", "nb-ag-bar");
    const seg = el("div", "nb-ag-seg");
    // The narrow panel has no Tree and starts on Flow's own list.
    for (const [m, label] of MODES.filter(([m]) => !state.narrow || m !== "tree")) {
      const btn = el("button", curMode() === m ? "on" : "", label);
      btn.onclick = () => { if (state.narrow) { state.modeNarrow = m; store.set({ agModeNarrow: m }); } else { state.mode = m; store.set({ agMode: m }); } state.sig = null; schedule(); };
      seg.appendChild(btn);
    }
    b.appendChild(seg);
    const note = el("span", "nb-ag-note", state.loading ? "Reading who uses what ..." : state.error ? `Could not read the users (${state.error}). Showing Flow's own list.` : `${shown} assets`);
    b.appendChild(note);
    return b;
  }

  const hasCard = (viewport, name) => nativeCards(viewport).find((e) => e.name === name);
  // Clicks the card in Flow's own list; when it isn't rendered yet, scrolls that list until it is.
  async function openNative(viewport, name) {
    const click = (e) => (e.card.querySelector(".novacura-item-card") || e.card).click();
    let e = hasCard(viewport, name);
    if (e) return click(e);
    const before = viewport.scrollTop;
    viewport.scrollTop = 0;
    for (let i = 0; i < 80; i++) {
      await new Promise((r) => setTimeout(r, 60));
      if ((e = hasCard(viewport, name))) { click(e); break; }
      const prev = viewport.scrollTop;
      viewport.scrollTop += Math.max(120, viewport.clientHeight * 0.8);
      if (viewport.scrollTop === prev) break;
    }
    if (!e) viewport.scrollTop = before;
  }

  // One asset as a card: Flow's own card (cloned) when it is rendered, else a plain one from the lookup.
  function cardFor(ctx, item, badge) {
    const wrap = el("div", "nb-ag-card");
    const native = !ctx.narrow && hasCard(ctx.viewport, item.name);
    if (native) wrap.appendChild(native.card.cloneNode(true));
    else {
      const g = el("div", "nb-ag-gen");
      g.append(el("span", "dot" + (item.type === "module" ? " module" : "")));
      const t = el("div"); t.append(el("b", "", item.name));
      if (item.description) t.append(el("small", "", item.description));
      g.appendChild(t); wrap.appendChild(g);
    }
    if (badge) { wrap.appendChild(el("span", "nb-ag-badge" + (badge.grey ? " g" : ""), badge.text)); if (badge.grey) wrap.classList.add("unused"); }
    wrap.onclick = (e) => { e.preventDefault(); e.stopPropagation(); openNative(ctx.viewport, item.name); };
    return wrap;
  }

  function renderGrouped(host, ctx) {
    const colors = { endpoints: "#0c65f4", scheduled: "#f59e0b", fragments: "#5fd0ff", modules: "#b36bff", unused: "#c8ccd6" };
    const filter = ctx.visible; // the names Flow's own search currently lets through, or null for all
    for (const sec of AssetGroups.build(state.data)) {
      const items = sec.items.filter((i) => !filter || filter.has(i.name));
      if (!items.length) continue;
      const s = el("div", "nb-ag-sec" + (state.folded[sec.key] ? " closed" : ""));
      s.style.setProperty("--c", colors[sec.key]);
      const h = el("div", "nb-ag-sh");
      h.append(el("span", "nb-ag-chev", "▼"), el("span", "t", sec.title), el("span", "nb-ag-cnt", String(items.length)), el("span", "d", sec.hint));
      h.onclick = () => { s.classList.toggle("closed"); state.folded[sec.key] = s.classList.contains("closed"); };
      const grid = el("div", "nb-ag-grid");
      for (const i of items) grid.appendChild(cardFor(ctx, i, sec.key === "modules" && i.unused ? { text: "not used", grey: true } : null));
      s.append(h, grid);
      host.appendChild(s);
    }
  }

  function renderTree(host, ctx) {
    const t = AssetGroups.tree(state.data);
    const counts = new Map();
    const count = (n) => { counts.set(n.id, (counts.get(n.id) || 0) + 1); n.children.forEach(count); };
    t.roots.forEach((r) => r.children.forEach(count)); t.orphans.forEach(count);
    const mk = (n, product) => {
      const nd = el("div", "nb-ag-nd" + (product ? " nb-ag-prod" : ""));
      const row = el("div", "nb-ag-row" + (n.children.length ? "" : " leaf"));
      row.append(el("span", "ch", "▼"));
      const native = !product && hasCard(ctx.viewport, n.name);
      const icon = native && native.card.querySelector(".asset-icon");
      if (icon) { const ic = el("span", "nb-ag-ic"); ic.appendChild(icon.cloneNode(true)); row.appendChild(ic); }
      const nm = el("span", "nm", n.name); nm.title = n.name; row.appendChild(nm);
      if (product && n.type) row.appendChild(el("span", "nb-ag-tag", n.type === "automation" ? (n.timer ? `scheduled · ${n.timer.label}` : n.diag ? `automation (${n.diag})` : n.webhook ? "automation · webhook" : "automation") : n.type));
      if (!product && counts.get(n.id) > 1) row.appendChild(el("span", "nb-ag-tag rep", ctx.narrow ? `×${counts.get(n.id)}` : `in ${counts.get(n.id)} places`));
      const local = !product && n.local !== false;
      row.onclick = (e) => { e.stopPropagation(); if (n.children.length) nd.classList.toggle("closed"); else if (local) openNative(ctx.viewport, n.name); };
      if (local && n.children.length) { const open = el("span", "nb-ag-tag", ctx.narrow ? "↗" : "open"); open.title = "Open"; open.onclick = (e) => { e.stopPropagation(); openNative(ctx.viewport, n.name); }; row.appendChild(open); }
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

  // Which assets Flow's own list holds right now (its search and filter narrow it). The list is
  // virtual, so its names are collected by scrolling it (it is invisible while our view shows).
  // Redone whenever the list's length changes.
  const coll = { key: null, names: null, running: false };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const listKey = (viewport) => { const sp = viewport.querySelector(".cdk-virtual-scroll-spacer"); return sp ? `h${sp.offsetHeight}` : `n${nativeCards(viewport).length}`; };
  async function collect(viewport) {
    coll.running = true;
    const names = new Set(), before = viewport.scrollTop;
    try {
      viewport.scrollTop = 0;
      for (let i = 0; i < 300; i++) {
        await sleep(60);
        nativeCards(viewport).forEach((e) => names.add(e.name));
        const prev = viewport.scrollTop;
        viewport.scrollTop += Math.max(120, viewport.clientHeight * 0.8);
        if (viewport.scrollTop === prev) break;
      }
      await sleep(60); nativeCards(viewport).forEach((e) => names.add(e.name));
    } finally { viewport.scrollTop = before; coll.running = false; }
    return names;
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
    const viewport = route && document.querySelector("app-asset-overview .scroll");
    const old = document.querySelector("body > .nb-ag");
    if (!viewport || state.off) {
      if (old) old.remove();
      release(viewport || document.querySelector(".scroll.nb-ag-hidden"));
      return;
    }
    const key = `${route[1]}/${route[2]}`;
    if (state.key !== key) { state.key = key; state.data = null; state.error = null; state.folded = {}; state.sig = null; load(route); }
    const host = ensureHost();
    const narrow = !document.querySelector(".asset-overview.expanded");
    const cards = nativeCards(viewport);
    const total = state.data ? state.data.assets.length : cards.length;
    state.narrow = narrow;
    const mode = curMode();
    const native = mode === "native" || !state.data;
    // Flow's search and filter: when its list holds fewer assets than the package, show only those.
    if (state.data && !native && !coll.running && coll.key !== listKey(viewport)) {
      const k = listKey(viewport);
      collect(viewport).then((names) => { coll.key = k; coll.names = names; state.sig = null; schedule(); });
    }
    const visible = coll.names && coll.names.size && coll.names.size < total ? coll.names : null;
    const sig = [mode, state.loading, !!state.data, state.error, narrow, visible ? [...visible].sort().join("|") : "all"].join("#");
    host.classList.toggle("narrow", narrow);
    if (sig !== state.sig || !host.childElementCount) {
      state.sig = sig;
      viewport.classList.toggle("nb-ag-hidden", !native);
      host.replaceChildren(bar(viewport, visible ? visible.size : total));
      if (!native) {
        const ctx = { viewport, narrow, visible };
        if (mode === "tree") renderTree(host, ctx); else renderGrouped(host, ctx);
      }
    }
    place(host, viewport, native);
  }

  let timer = null;
  function schedule() { clearTimeout(timer); timer = setTimeout(sync, 150); }
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  window.addEventListener("resize", schedule); window.addEventListener("scroll", schedule, true);
  setInterval(() => { if (document.querySelector("body > .nb-ag")) sync(); }, 400); // follows Flow's list while it animates or moves
  window.addEventListener("hashchange", schedule);
  schedule();
})();
