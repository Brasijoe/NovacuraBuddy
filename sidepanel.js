const TAB_KEY = "activeTab";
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
  if (name === "quick-reports" && !qrLoadedOnce) refreshQuickReports();
  if (name === "quick-reports") qruOnShow();
  if (name === "custom-lus" && !clLoadedOnce) refreshCustomLus();
  if (name === "flow-deps") fdOnShow();
  if (name === "flow-docs") fdocOnShow();
  if (name === "module-compare") mcOnShow();
  if (name === "step-recorder") srOnShow(); else if (typeof srOnHide === "function") srOnHide();
  if (name === "commit-chain") ccOnShow();
  if (name === "flow-analysis") faOnShow();
  if (name === "classic-migration") cmOnShow();
  if (name === "event-triggers") etOnShow();
  if (name === "entity-check") ecOnShow();
  if (name === "step-pin") spOnShow(); else spOnHide();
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
try { initialTab = TABS.includes(localStorage.getItem(TAB_KEY)) ? localStorage.getItem(TAB_KEY) : "tracker"; } catch { /* default */ }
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
  const clToggle = document.getElementById("clToggle");
  chrome.storage.local.get("clLabelsOn").then(({ clLabelsOn }) => { clToggle.checked = !!clLabelsOn; });
  clToggle.addEventListener("change", () => chrome.storage.local.set({ clLabelsOn: clToggle.checked }));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.clLabelsOn) clToggle.checked = !!changes.clLabelsOn.newValue;
  });
}


// Tab selection (Settings): unticked tabs are hidden in the sidebar; stored between sessions.
(() => {
  const KEY = "hiddenTabs";
  const list = document.getElementById("tabVisList");
  let hidden = new Set();
  const nameOf = (tab) => [...document.getElementById(`tab-${tab}`).childNodes].find((n) => n.nodeType === 3)?.textContent.trim() || tab;
  function apply() {
    for (const tab of TABS) {
      if (tab === "basic-data") continue;
      const btn = document.getElementById(`tab-${tab}`);
      (btn.closest(".tab-menu-row") || btn).hidden = hidden.has(tab);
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
