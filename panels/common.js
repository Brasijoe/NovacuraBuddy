function send(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError || !response) {
        resolve({ ok: false, error: (chrome.runtime.lastError && chrome.runtime.lastError.message) || "No response from the extension's background page — try again." });
        return;
      }
      resolve(response);
    });
  });
}

// An error from something the user did (Create, Activate, Search, ...) stays until their next
// action or a click on the banner. Without this the 5s background poll's next success wiped it
// within milliseconds, so a failed Create looked like "nothing happened".
let errorIsSticky = false;

function showNotice(message) {
  const el = document.getElementById("notice");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(showNotice.timer);
  showNotice.timer = setTimeout(() => { el.hidden = true; }, 6000);
}

function showError(message, sticky) {
  const el = document.getElementById("error");
  el.textContent = message;
  el.hidden = false;
  errorIsSticky = !!sticky;
}

function clearError(force) {
  if (errorIsSticky && !force) return;
  const el = document.getElementById("error");
  el.hidden = true;
  el.textContent = "";
  errorIsSticky = false;
}

document.getElementById("error").addEventListener("click", () => clearError(true));

async function sendOrShowError(message, sticky) {
  const response = await send(message);
  offerModuleUpdateGuide(response, message && message.baseUrl);
  offerUnlock(response);
  if (response && response.needsMasterPassword) refreshLockStatus();
  if (!response.ok) {
    showError(response.error || "Something went wrong.", sticky);
    return null;
  }
  clearError();
  return response;
}

let currentBaseUrl = null;
let currentInstances = [];

function updateCurrentInstanceLabel() {
  const instance = currentInstances.find((i) => i.baseUrl === currentBaseUrl);
  document.getElementById("currentInstanceName").textContent = instance ? instance.name : "";
  document.getElementById("currentInstanceLabel").hidden = !instance; // nothing to show until an IFS instance is chosen
}

// The unlock field is the normal way in; the Add-instance form's field still works as before.
const fieldValue = (id) => { const el = document.getElementById(id); return el ? el.value : ""; };
const masterPasswordOf = () => fieldValue("unlockPassword") || fieldValue("masterPassword");

// The unlocked key lives in session storage like IFS Buddy's (cleared by a browser restart or an
// extension reload), so the panel needs its own place to re-enter the master password — the
// equivalent of IFS Buddy's unlock dialog — not just the collapsed Add-instance form.
async function refreshLockStatus() {
  if (!document.getElementById("unlockRow")) return; // pages without the unlock UI (editor tabs)
  const response = await send({ type: "GET_LOCK_STATUS" });
  if (!response || !response.ok) return;
  const locked = response.passwordSet && !response.unlocked;
  document.getElementById("unlockRow").hidden = !locked;
  const chip = document.getElementById("lockStatus");
  chip.hidden = !response.passwordSet;
  chip.textContent = locked ? "Locked" : "Unlocked";
  chip.className = "status " + (locked ? "status-locked" : "status-unlocked");
  chip.title = locked
    ? "Saved IFS credentials are locked — enter the master password in the Unlock field."
    : "Saved IFS credentials are unlocked for this browser session.";
}

async function unlock() {
  const field = document.getElementById("unlockPassword");
  if (!field.value) return;
  const response = await actionOrShowError({ type: "UNLOCK", masterPassword: field.value });
  field.value = "";
  if (response) {
    refreshLockStatus();
    document.dispatchEvent(new Event("ifs-unlocked")); // panels that failed while locked reload themselves
  }
}

// Forgotten master password: inline confirmation (window.confirm is blocked in the side panel).
const forgotBtnEl = document.getElementById("forgotPasswordBtn");
if (forgotBtnEl) {
  const box = document.getElementById("resetPasswordBox");
  forgotBtnEl.addEventListener("click", () => { box.hidden = false; });
  document.getElementById("resetPasswordCancel").addEventListener("click", () => { box.hidden = true; });
  document.getElementById("resetPasswordConfirm").addEventListener("click", async () => {
    const response = await actionOrShowError({ type: "RESET_MASTER_PASSWORD" });
    box.hidden = true;
    if (response) {
      refreshLockStatus();
      document.dispatchEvent(new Event("ifs-unlocked"));
    }
  });
}

const unlockBtnEl = document.getElementById("unlockBtn");
if (unlockBtnEl) unlockBtnEl.addEventListener("click", unlock);
const unlockPasswordEl = document.getElementById("unlockPassword");
if (unlockPasswordEl) unlockPasswordEl.addEventListener("keydown", (e) => { if (e.key === "Enter") unlock(); });

/** Why Create/Activate can't run right now ("" when it can), from a GET_DESIGNER_STATUS response.
 *  Shared by the Projection Tracker and Quick Reports so both explain it the same way. */
function designerBlockReason(designer) {
  if (!designer.open) return "No Flow Designer tab active — switch to the Designer tab of the flow (Create/Activate act on it).";
  if (!designer.hasFlowToken) return "Designer tab found, but no Flow session yet — click anywhere in the Designer tab once.";
  return "";
}

/** The one way any panel creates the Flow module for an IFS projection and activates it in the
 *  open Designer flow. The Projection Tracker and Quick Reports both call this, so the module flow
 *  is the same everywhere. */
function createAndActivateModule(baseUrl, projectionName) {
  return actionOrShowError({ type: "CREATE_MODULE", baseUrl, projectionName, masterPassword: masterPasswordOf() });
}

/** A user-initiated request: clears any previous action error first, and keeps its own error
 *  visible (sticky) instead of letting the next background poll wipe it. */
function actionOrShowError(message) {
  clearError(true);
  return sendOrShowError(message, true);
}

/** Runs one action with immediate visual feedback: the button that triggered it shows its
 *  in-progress label and disables right away, before the network round-trip even starts — "No
 *  visual updates on what's happening" was a real gap, not just a perception problem. */
function runAction(btn, busyLabel, action) {
  const originalLabel = btn.textContent;
  btn.disabled = true;
  btn.textContent = busyLabel;
  action()
    .catch(() => {}) // sendOrShowError already surfaced the error in the banner
    .finally(() => {
      btn.textContent = originalLabel;
      refreshProjections();
    });
}

/** An inline "Credentials are locked" form with an Unlock button, for any place that cannot continue while the master key is locked
 *  (the side panel's own unlock row can be out of sight when the header is retracted). After a successful unlock the usual
 *  "ifs-unlocked" event is fired, so panels that failed while locked reload themselves. */
function renderUnlockForm(container) {
  container.innerHTML = "";
  const note = document.createElement("div");
  note.textContent = "Credentials are locked. Enter the master password to unlock them.";
  const input = document.createElement("input");
  input.type = "password";
  input.placeholder = "Master password";
  const button = document.createElement("button");
  button.textContent = "Unlock";
  const msg = document.createElement("span");
  const go = async () => {
    if (!input.value) { msg.textContent = " Enter the master password first."; return; }
    button.disabled = true; msg.textContent = " Unlocking…";
    const response = await send({ type: "UNLOCK", masterPassword: input.value });
    input.value = ""; button.disabled = false;
    if (!response || !response.ok) { msg.textContent = ` ${(response && response.error) || "Could not unlock."}`; return; }
    msg.textContent = "";
    if (typeof refreshLockStatus === "function") refreshLockStatus();
    document.dispatchEvent(new Event("ifs-unlocked"));
  };
  button.addEventListener("click", go);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  container.append(note, input, button, msg);
}

/** The text for a failed background response; a locked credential store gets the unlock hint. */
function explainLocked(response) {
  offerModuleUpdateGuide(response);
  offerUnlock(response);
  return response.needsMasterPassword
    ? "Saved credentials are locked — unlock them in the NovacuraBuddy side panel, then try again."
    : response.error;
}


/** A response with code NEEDS_MODULE_UPDATE (the Flow module behind a Via-Flow instance is older than this Buddy needs):
 *  next to the message, a button opens the setup guide for that instance. Shared by every tab that shows such a hint. */
function offerModuleUpdateGuide(response, baseUrl) {
  if (!response || response.code !== "NEEDS_MODULE_UPDATE") return;
  let bar = document.getElementById("moduleUpdateBar");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "moduleUpdateBar";
    bar.className = "banner banner-warning";
    const anchor = document.getElementById("error") || document.body.firstChild;
    anchor.parentNode.insertBefore(bar, anchor.nextSibling);
  }
  const target = baseUrl || (typeof currentBaseUrl !== "undefined" ? currentBaseUrl : null);
  bar.innerHTML = "";
  const text = document.createElement("span");
  text.textContent = response.error || "The Flow module for this instance needs an update.";
  const btn = document.createElement("button");
  btn.className = "btn-primary";
  btn.textContent = "Open the setup guide";
  btn.addEventListener("click", () => {
    const url = chrome.runtime.getURL("flow-setup.html") + (target ? `?baseUrl=${encodeURIComponent(target)}` : "");
    chrome.windows.create({ url, type: "popup", width: 640, height: 820 }).catch(() => window.open(url, "nbFlowSetup", "popup,width=640,height=820"));
    bar.hidden = true;
  });
  const close = document.createElement("button");
  close.className = "btn-ghost";
  close.textContent = "Dismiss";
  close.addEventListener("click", () => { bar.hidden = true; });
  bar.append(text, btn, close);
  bar.hidden = false;
}

/** A response with needsMasterPassword (the saved credentials are locked): a visible bar with the unlock form, in every tab
 *  and for Direct and Via Flow alike (the side panel's own unlock row can be out of sight in the retracted header).
 *  It goes away by itself once the credentials are unlocked ("ifs-unlocked"). */
function offerUnlock(response) {
  if (!response || !response.needsMasterPassword) return;
  let bar = document.getElementById("unlockBar");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "unlockBar";
    bar.className = "banner banner-warning unlock-bar";
    const anchor = document.getElementById("error") || document.body.firstChild;
    anchor.parentNode.insertBefore(bar, anchor.nextSibling);
    document.addEventListener("ifs-unlocked", () => { bar.hidden = true; });
  }
  if (!bar.hidden && bar.childElementCount) return; // already showing: keep what the user is typing
  renderUnlockForm(bar);
  bar.hidden = false;
}

/** A page of the extension cannot route fetch to the Flow endpoint itself. For an instance set to Via Flow this wraps the page's fetch so that
 *  calls to that IFS origin go through the background (IFS_FETCH), which sends them through Flow. Other URLs are left alone. */
const bridgedIfsOrigins = new Set();
function bridgeFlowFetch(origin) {
  if (bridgedIfsOrigins.has(origin)) return;
  bridgedIfsOrigins.add(origin);
  if (!window.__nbNativeFetch) {
    window.__nbNativeFetch = window.fetch.bind(window);
    window.fetch = async (input, init = {}) => {
      const url = typeof input === "string" ? input : input.url;
      let o = null;
      try { o = new URL(url).origin; } catch { /* relative URL */ }
      if (!o || !bridgedIfsOrigins.has(o)) return window.__nbNativeFetch(input, init);
      const raw = init.headers || {};
      const headers = {};
      for (const [k, v] of (typeof raw.entries === "function" ? raw.entries() : Object.entries(raw))) headers[k] = String(v);
      const r = await send({ type: "IFS_FETCH", url, init: { method: init.method || "GET", headers, body: typeof init.body === "string" ? init.body : undefined } });
      if (!r || !r.ok) throw Object.assign(new Error((r && r.error) || "No answer from the extension."), { code: r && r.code });
      const noBody = r.status === 204 || r.status === 205 || r.status === 304;
      return new Response(noBody ? null : r.text, { status: r.status });
    };
  }
}
