const TAB_KEY = "activeTab";
const TABS = ["tracker", "recorder", "quick-reports", "custom-lus", "flow-deps", "flow-docs", "api-modules", "flows", "classic-migration", "step-recorder", "module-compare", "commit-chain", "flow-analysis", "permission-check", "entity-check", "event-triggers", "step-pin", "permission-sets", "basic-data"];

function showTab(name) {
  for (const tab of TABS) {
    document.getElementById(`tab-${tab}`).classList.toggle("is-active", tab === name);
    document.getElementById(`panel-${tab}`).hidden = tab !== name;
  }
  for (const group of document.querySelectorAll(".tab-group")) {
    const active = group.querySelector(".tab-item.is-active");
    const btn = group.querySelector(".tab-group-btn");
    btn.classList.toggle("is-active", !!active);
    btn.title = active ? active.textContent : "";
  }
  // Slim bar at the top: icon + name of the open tab (the header and the tabs are hidden until the mouse is at the top).
  const openItem = document.getElementById(`tab-${name}`);
  document.getElementById("slimIcon").innerHTML = tabIconSvg(name);
  document.getElementById("slimName").textContent = [...openItem.childNodes].find((n) => n.nodeType === 3).textContent.trim();
  document.getElementById("hdrWrap").classList.remove("is-open"); // a tab was picked: retract the header again
  document.getElementById("slimBar").setAttribute("aria-expanded", "false");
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

for (const tab of TABS) document.getElementById(`tab-${tab}`).addEventListener("click", () => { showTab(tab); closeTabMenus(); });

// Tab group menus: hover opens them through CSS; click, Enter/Space and the arrow keys open them
// here for touch and keyboard. After a pick the menu stays shut until the pointer leaves it.
function closeTabMenus(except) {
  for (const group of document.querySelectorAll(".tab-group")) {
    if (group === except) continue;
    group.classList.remove("is-open");
    group.querySelector(".tab-group-btn").setAttribute("aria-expanded", "false");
  }
}
function openTabMenu(group, focusItem) {
  closeTabMenus(group);
  group.classList.add("is-open");
  group.classList.remove("is-suppressed");
  group.querySelector(".tab-group-btn").setAttribute("aria-expanded", "true");
  if (focusItem) (group.querySelector(".tab-item.is-active") || group.querySelector(".tab-item")).focus();
}
for (const group of document.querySelectorAll(".tab-group")) {
  const btn = group.querySelector(".tab-group-btn");
  const items = () => [...group.querySelectorAll(".tab-item")];
  btn.addEventListener("click", () => {
    if (group.classList.contains("is-open")) { closeTabMenus(); group.classList.add("is-suppressed"); }
    else openTabMenu(group, false);
  });
  btn.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") { e.preventDefault(); openTabMenu(group, true); }
  });
  group.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { closeTabMenus(); group.classList.add("is-suppressed"); btn.focus(); return; }
    const list = items();
    const i = list.indexOf(document.activeElement);
    if (i < 0) return;
    if (e.key === "ArrowDown") { e.preventDefault(); list[(i + 1) % list.length].focus(); }
    if (e.key === "ArrowUp") { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
  });
  for (const item of items()) item.addEventListener("click", () => { group.classList.add("is-suppressed"); item.blur(); });
  group.addEventListener("mouseleave", () => { group.classList.remove("is-suppressed"); closeTabMenus(); });
  group.addEventListener("focusout", (e) => { if (!group.contains(e.relatedTarget)) group.classList.remove("is-open"); });
}
document.addEventListener("click", (e) => { if (!e.target.closest(".tab-group")) closeTabMenus(); });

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
