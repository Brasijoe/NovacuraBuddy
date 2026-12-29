const TAB_KEY = "activeTab";
const SPLIT_KEY = "splitTab";
let splitTab = null; // second tab shown below the first (split view)
/* Tabs that only work with build.novacura.com open in the tab this side panel belongs to (the panel is per tab). On any
   other site they are disabled in the sidebar, and an open one shows a note instead of its content. */
const HUB_ONLY_TABS = { "flow-analysis": "Flow Analysis follows the Hub page", "step-pin": "Pin Step reads the step window of the Flow Designer" };
let onHubSite = true; // set from this panel's tab once it is known (see the end of this file)
// Tabs kept in the code but hidden from the menu and the Settings list in releases.
const TABS_NOT_RELEASED = ["classic-migration"];
const TABS = ["tracker", "recorder", "quick-reports", "custom-lus", "flow-deps", "flow-docs", "api-modules", "flows", "classic-migration", "step-recorder", "module-compare", "commit-chain", "flow-analysis", "permission-check", "entity-check", "event-triggers", "step-pin", "permission-sets", "basic-data"];

function showTab(name) {
  for (const tab of TABS) {
    document.getElementById(`tab-${tab}`).classList.toggle("is-active", tab === name);
    document.getElementById(`panel-${tab}`).hidden = tab !== name;
  }
  for (const group of document.querySelectorAll(".tab-group")) { // the group of the open tab is marked in the sidebar
    group.classList.toggle("has-active", !!group.querySelector(".tab-item.is-active"));
  }
  // Slim bar at the top: icon + name of the open tab (the header is hidden until the mouse is at the top, the tabs until it is at the right edge).
  const openItem = document.getElementById(`tab-${name}`);
  document.getElementById("slimIcon").innerHTML = tabIconSvg(name);
  document.getElementById("slimName").textContent = [...openItem.childNodes].find((n) => n.nodeType === 3).textContent.trim();
  document.getElementById("hdrWrap").classList.remove("is-open"); // a tab was picked: retract the header and the sidebar again
  document.getElementById("slimBar").setAttribute("aria-expanded", "false");
  document.getElementById("sideNav").classList.remove("is-open");
  document.getElementById("sideNavHandle").setAttribute("aria-expanded", "false");
  if (document.activeElement && document.getElementById("sideNav").contains(document.activeElement)) document.activeElement.blur();
  try { localStorage.setItem(TAB_KEY, name); } catch { /* per-viewer convenience only */ }
  if (splitTab === name) setSplit(null); // the tab is already open in the second pane: close that pane
  applySplit();
  runOnShow(name);
  if (splitTab) runOnShow(splitTab);
  if (name !== "step-recorder" && splitTab !== "step-recorder" && typeof srOnHide === "function") srOnHide();
  if (name !== "step-pin" && splitTab !== "step-pin") spOnHide();
}

function runOnShow(name) {
  if (HUB_ONLY_TABS[name] && !onHubSite) return; // not on build.novacura.com: the tab shows its note only
  if (name === "quick-reports" && !qrLoadedOnce) refreshQuickReports();
  if (name === "quick-reports") qruOnShow();
  if (name === "custom-lus" && !clLoadedOnce) refreshCustomLus();
  else if (name === "custom-lus") refreshClLoadFlowProps(); // Flow may have become reachable since the last look
  if (name === "flow-deps") fdOnShow();
  if (name === "flow-docs") fdocOnShow();
  if (name === "module-compare") mcOnShow();
  if (name === "step-recorder") srOnShow();
  if (name === "commit-chain") ccOnShow();
  if (name === "flow-analysis") faOnShow();
  if (name === "classic-migration") cmOnShow();
  if (name === "event-triggers") etOnShow();
  if (name === "entity-check") ecOnShow();
  if (name === "step-pin") spOnShow();
}
// Tab icons in front of every tab in the menus.
for (const tab of TABS) {
  const item = document.getElementById(`tab-${tab}`);
  const icon = document.createElement("span");
  icon.className = "tab-icon";
  icon.innerHTML = tabIconSvg(tab);
  item.prepend(icon);
}

// The slim bar: clicking it (touch, keyboard) opens or closes the header; the lock state shows on it.
{
  const wrap = document.getElementById("hdrWrap"), bar = document.getElementById("slimBar");
  bar.addEventListener("click", () => { const open = wrap.classList.toggle("is-open"); bar.setAttribute("aria-expanded", String(open)); });
  const lockStatus = document.getElementById("lockStatus"), slimLock = document.getElementById("slimLock");
  const syncLock = () => { slimLock.hidden = lockStatus.hidden || !lockStatus.classList.contains("status-locked"); };
  new MutationObserver(syncLock).observe(lockStatus, { attributes: true, childList: true, characterData: true, subtree: true });
  syncLock();
}

// After unlocking the saved credentials, reload what the open tab could not read while locked.
document.addEventListener("ifs-unlocked", () => {
  const name = TABS.find((t) => !document.getElementById(`panel-${t}`).hidden);
  if (name === "flow-deps") fdOnShow();
  if (name === "quick-reports" && !qrLoadedOnce) refreshQuickReports();
  if (name === "custom-lus" && !clLoadedOnce) refreshCustomLus();
});

for (const tab of TABS) document.getElementById(`tab-${tab}`).addEventListener("click", () => showTab(tab));

// Sidebar at the right edge: opens on hover through CSS; the strip opens it on click (touch, keyboard). Arrow keys move through the tabs.
{
  const nav = document.getElementById("sideNav"), handle = document.getElementById("sideNavHandle");
  handle.addEventListener("click", () => { const open = nav.classList.toggle("is-open"); handle.setAttribute("aria-expanded", String(open)); });
  nav.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { nav.classList.remove("is-open"); handle.setAttribute("aria-expanded", "false"); handle.blur(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const list = [...nav.querySelectorAll(".tab-item")], i = list.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    list[(i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length].focus();
  });
  document.addEventListener("click", (e) => { if (!e.target.closest("#sideNav")) { nav.classList.remove("is-open"); handle.setAttribute("aria-expanded", "false"); } });
  // Pin: the sidebar stays open next to the content; remembered between sessions.
  const pin = document.getElementById("sideNavPin");
  const setPinned = (on) => { nav.classList.toggle("is-pinned", on); document.body.classList.toggle("nav-pinned", on); pin.setAttribute("aria-pressed", String(on)); pin.title = on ? "Unpin the sidebar" : "Pin the sidebar open"; };
  pin.addEventListener("click", () => { const on = !nav.classList.contains("is-pinned"); setPinned(on); chrome.storage.local.set({ sideNavPinned: on }); });
  chrome.storage.local.get("sideNavPinned").then((r) => setPinned(!!r.sideNavPinned)).catch(() => {});
}

let initialTab = "tracker";
try { initialTab = TABS.includes(localStorage.getItem(TAB_KEY)) && !TABS_NOT_RELEASED.includes(localStorage.getItem(TAB_KEY)) ? localStorage.getItem(TAB_KEY) : "tracker"; } catch { /* default */ }
showTab(initialTab);

// Another part of Buddy asks for a tab (the Pin Step button in the Designer's step window opens the Pin step tab).
function applyOpenTab(request) {
  if (request && TABS.includes(request.tab) && Date.now() - request.at < 15000) showTab(request.tab);
}
chrome.storage.local.get("nbOpenTab").then((r) => applyOpenTab(r.nbOpenTab)).catch(() => {});
chrome.storage.onChanged.addListener((changes, area) => { if (area === "local" && changes.nbOpenTab) applyOpenTab(changes.nbOpenTab.newValue); });

initTrackingToggle();
refreshLockStatus();
refreshInstances();
refreshGithubStatus();
refreshProjections();
let lastUnmatchedHostsKey = null;
async function refreshUnmatchedHosts() {
  const response = await send({ type: "GET_UNMATCHED_HOSTS" });
  if (!response || !response.ok) return;
  const key = response.hosts.join("\n");
  if (key === lastUnmatchedHostsKey) return; // unchanged: keep the DOM (and any button mid-click) as is
  lastUnmatchedHostsKey = key;
  const container = document.getElementById("unmatchedHosts");
  container.innerHTML = "";
  for (const host of response.hosts) {
    const notice = document.createElement("div");
    notice.className = "banner banner-warning";
    const label = document.createElement("span");
    label.textContent = `IFS instance ${host} isn't set up yet.`;
    const save = document.createElement("button");
    save.textContent = "Save now";
    save.className = "btn-primary";
    save.onclick = () => {
      showTab("basic-data");
      prefillInstanceForm({ baseUrl: `https://${host}`, name: host });
    };
    const dismiss = document.createElement("button");
    dismiss.textContent = "Dismiss";
    dismiss.className = "btn-ghost";
    dismiss.onclick = async () => { await send({ type: "DISMISS_UNMATCHED_HOST", host }); refreshUnmatchedHosts(); };
    notice.append(label, save, dismiss);
    container.appendChild(notice);
  }
}

initRecorderPanel();
initQuickReportsPanel();
initCustomLusPanel();
initApiModulesPanel();
initFlowTransferPanel();
initStepPinPanel();
refreshUpdateBanner();
refreshUnmatchedHosts();
setInterval(() => { refreshProjections(); refreshLockStatus(); refreshUnmatchedHosts(); refreshQrDesignerState(); refreshApiDesignerState(); refreshFlowTransferState(); refreshModuleCompareState(); refreshQruState(); refreshCommitChainState(); refreshFlowAnalysisState(); }, 5000);


// Connector labels in the Flow Designer on/off (content/designer.js reads the same setting).
{
  const toggles = [document.getElementById("clToggle"), document.getElementById("clToggle2")].filter(Boolean); // header and Settings
  const setAll = (on) => toggles.forEach((t) => { t.checked = on; });
  chrome.storage.local.get("clLabelsOn").then(({ clLabelsOn }) => setAll(!!clLabelsOn));
  for (const t of toggles) t.addEventListener("change", () => { setAll(t.checked); chrome.storage.local.set({ clLabelsOn: t.checked }); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.clLabelsOn) setAll(!!changes.clLabelsOn.newValue);
  });
}

// Tab selection (Settings): unticked tabs are hidden in the sidebar; stored between sessions.
(() => {
  const KEY = "hiddenTabs";
  const NOT_RELEASED = TABS_NOT_RELEASED; // never offered, even in the Settings list
  const list = document.getElementById("tabVisList");
  let hidden = new Set();
  const nameOf = (tab) => [...document.getElementById(`tab-${tab}`).childNodes].find((n) => n.nodeType === 3)?.textContent.trim() || tab;
  function apply() {
    for (const tab of TABS) {
      if (tab === "basic-data") continue;
      const btn = document.getElementById(`tab-${tab}`);
      (btn.closest(".tab-menu-row") || btn).hidden = hidden.has(tab) || NOT_RELEASED.includes(tab);
    }
    for (const g of document.querySelectorAll(".tab-group:not(.tab-group-solo)")) {
      g.hidden = ![...g.querySelectorAll(".tab-menu-row")].some((r) => !r.hidden);
    }
    for (const cb of list.querySelectorAll("input")) cb.checked = !hidden.has(cb.dataset.tab);
  }
  for (const g of document.querySelectorAll(".tab-group:not(.tab-group-solo)")) {
    const t = g.querySelector(".tab-group-title");
    const h = document.createElement("div");
    h.className = "tab-vis-group";
    h.textContent = t ? t.textContent : "";
    list.appendChild(h);
    for (const btn of g.querySelectorAll(".tab-item")) {
      const tab = btn.id.replace(/^tab-/, "");
      if (NOT_RELEASED.includes(tab)) continue;
      const label = document.createElement("label");
      label.className = "tab-vis-item";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.dataset.tab = tab;
      cb.addEventListener("change", () => {
        if (cb.checked) hidden.delete(tab); else hidden.add(tab);
        chrome.storage.local.set({ [KEY]: [...hidden] });
        apply();
      });
      label.append(cb, document.createTextNode(nameOf(tab)));
      list.appendChild(label);
    }
  }
  chrome.storage.local.get(KEY).then((r) => { hidden = new Set(r[KEY] || []); apply(); }).catch(() => {});
  chrome.storage.onChanged.addListener((c, area) => { if (area === "local" && c[KEY]) { hidden = new Set(c[KEY].newValue || []); apply(); } });
  apply();
})();


// Split view: a second tab shows below the open one, each in its own scrolling pane. Started with the split button in the sidebar; remembered.
function setSplit(name) {
  splitTab = name;
  try { if (name) localStorage.setItem(SPLIT_KEY, name); else localStorage.removeItem(SPLIT_KEY); } catch { /* convenience only */ }
}

function applySplit() {
  const main = TABS.find((t) => !document.getElementById(`panel-${t}`).hidden);
  if (splitTab && splitTab === main) splitTab = null;
  document.body.classList.toggle("split-on", !!splitTab);
  const bar = document.getElementById("splitBar");
  for (const tab of TABS) {
    const panel = document.getElementById(`panel-${tab}`);
    panel.classList.toggle("pane-main", !!splitTab && tab === main);
    panel.classList.toggle("pane-split", !!splitTab && tab === splitTab);
    if (splitTab && tab === splitTab) panel.hidden = false;
    document.getElementById(`tab-${tab}`).classList.toggle("is-split", tab === splitTab);
    const btn = document.getElementById(`split-${tab}`);
    if (btn) btn.setAttribute("aria-pressed", String(tab === splitTab));
  }
  bar.hidden = !splitTab;
  if (splitTab) {
    const item = document.getElementById(`tab-${splitTab}`);
    document.getElementById("splitIcon").innerHTML = tabIconSvg(splitTab);
    document.getElementById("splitName").textContent = [...item.childNodes].find((n) => n.nodeType === 3).textContent.trim();
  }
}

{
  for (const tab of TABS) {
    const btn = document.getElementById(`tab-${tab}`), row = btn.closest(".tab-menu-row");
    if (!row) continue; // Settings has no split button
    const sp = document.createElement("button");
    sp.type = "button"; sp.id = `split-${tab}`; sp.className = "tab-split-btn"; sp.setAttribute("aria-pressed", "false");
    sp.title = "Show this tab next to the open one (split view)";
    sp.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 12h18"/></svg>';
    sp.addEventListener("click", (e) => {
      e.stopPropagation();
      const main = TABS.find((t) => !document.getElementById(`panel-${t}`).hidden);
      setSplit(splitTab === tab || tab === main ? null : tab);
      showTab(main);
    });
    row.insertBefore(sp, btn.nextSibling);
  }
  document.getElementById("splitClose").addEventListener("click", () => { setSplit(null); showTab(TABS.find((t) => !document.getElementById(`panel-${t}`).hidden)); });
  let saved = null;
  try { saved = localStorage.getItem(SPLIT_KEY); } catch { /* ignore */ }
  if (saved && TABS.includes(saved) && !TABS_NOT_RELEASED.includes(saved)) { splitTab = saved; const main = TABS.find((t) => !document.getElementById(`panel-${t}`).hidden); if (main) showTab(main); }
}

// Drag the divider (the split bar) to resize the two panes; the ratio is remembered.
{
  const bar = document.getElementById("splitBar");
  const RATIO_KEY = "splitRatio";
  const setRatio = (r) => document.body.style.setProperty("--split-main", String(Math.min(0.85, Math.max(0.15, r))));
  try { const r = parseFloat(localStorage.getItem(RATIO_KEY)); if (r > 0) setRatio(r); } catch { /* default */ }
  bar.addEventListener("pointerdown", (e) => {
    if (e.target.closest("#splitClose")) return;
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    document.body.classList.add("split-drag");
    const top = document.querySelector(".pane-main").getBoundingClientRect().top, bottom = window.innerHeight - 8;
    const move = (ev) => setRatio((ev.clientY - top) / Math.max(1, bottom - top - bar.offsetHeight));
    const up = () => {
      bar.removeEventListener("pointermove", move); bar.removeEventListener("pointerup", up); bar.removeEventListener("pointercancel", up);
      document.body.classList.remove("split-drag");
      try { localStorage.setItem(RATIO_KEY, document.body.style.getPropertyValue("--split-main")); } catch { /* convenience only */ }
    };
    bar.addEventListener("pointermove", move); bar.addEventListener("pointerup", up); bar.addEventListener("pointercancel", up);
  });
}

// Hub-only tabs (HUB_ONLY_TABS): follow the address of the tab this panel belongs to.
{
  const isHub = (url) => { try { return new URL(url).hostname === "build.novacura.com"; } catch { return false; } };
  function applyHubSite(on) {
    const changed = on !== onHubSite;
    onHubSite = on;
    for (const [tab, why] of Object.entries(HUB_ONLY_TABS)) {
      const btn = document.getElementById(`tab-${tab}`), panel = document.getElementById(`panel-${tab}`), split = document.getElementById(`split-${tab}`);
      btn.disabled = !on;
      btn.title = on ? "" : `${why}: open build.novacura.com in this tab to use it.`;
      if (split) split.disabled = !on;
      let note = panel.querySelector(":scope > .site-off-note");
      if (!note) {
        note = document.createElement("p");
        note.className = "site-off-note";
        note.textContent = `${why}, so it works only on build.novacura.com. Open build.novacura.com in this tab to use it.`;
        panel.prepend(note);
      }
      panel.classList.toggle("site-off", !on);
      if (!changed || panel.hidden) continue;
      if (on) runOnShow(tab); // the open tab starts working without being clicked again
      else if (tab === "step-pin") spOnHide();
    }
  }
  chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
    if (!tab) return;
    applyHubSite(isHub(tab.url || tab.pendingUrl));
    chrome.tabs.onUpdated.addListener((id, change) => { if (id === tab.id && change.url) applyHubSite(isHub(change.url)); });
  }, () => {});
}
