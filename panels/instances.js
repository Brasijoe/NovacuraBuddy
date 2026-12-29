// Side panel: the saved IFS instances (data only). Managing them is done on the Settings page (settings.html).
const SELECTED_INSTANCE_KEY = "selectedInstanceUrl";
const INSTANCES_STORAGE_KEY = "ifsInstances";

async function refreshInstances() {
  const response = await sendOrShowError({ type: "LIST_INSTANCES" });
  if (!response) return;
  currentInstances = response.instances;
  if (!currentBaseUrl) {
    const stored = (await chrome.storage.local.get(SELECTED_INSTANCE_KEY))[SELECTED_INSTANCE_KEY];
    currentBaseUrl = currentInstances.some((i) => i.baseUrl === stored) ? stored : (currentInstances[0] && currentInstances[0].baseUrl) || null;
  } else if (!currentInstances.some((i) => i.baseUrl === currentBaseUrl)) currentBaseUrl = currentInstances[0] ? currentInstances[0].baseUrl : null;
  updateCurrentInstanceLabel();
}

/** Opens the Settings page in a browser tab (an open one is reused). section: general | ifs | flow | github | backup. */
async function openSettingsPage(section, params) {
  const url = chrome.runtime.getURL("settings.html") + (section ? `#${section}${params ? "?" + new URLSearchParams(params) : ""}` : "");
  const existing = (await chrome.tabs.query({ url: chrome.runtime.getURL("settings.html") + "*" }))[0];
  if (existing) { await chrome.tabs.update(existing.id, { url, active: true }); await chrome.windows.update(existing.windowId, { focused: true }); }
  else await chrome.tabs.create({ url });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[SELECTED_INSTANCE_KEY] && changes[SELECTED_INSTANCE_KEY].newValue !== currentBaseUrl) {
    currentBaseUrl = changes[SELECTED_INSTANCE_KEY].newValue;
    resetProjectionList();
    refreshInstances();
    refreshProjections();
  } else if (changes[INSTANCES_STORAGE_KEY]) refreshInstances();
});
