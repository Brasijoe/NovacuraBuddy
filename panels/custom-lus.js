let clLoadedOnce = false;
let clOpenForm = null; // the one expanded deploy form in the library list: { close() }

function openClEditor(query) {
  chrome.tabs.create({ url: chrome.runtime.getURL(`cl-editor.html?${query}`) });
}

function clHint(id, text) {
  const el = document.getElementById(id);
  el.textContent = text || "";
  el.hidden = !text;
}

function buildClLibraryRow(lu) {
  const li = document.createElement("li");
  li.className = "qr-item";
  const head = document.createElement("div");
  head.className = "qr-head";
  const name = document.createElement("span");
  name.className = "qr-name";
  name.textContent = lu.name;
  const count = document.createElement("span");
  count.className = "list-count";
  count.textContent = `${lu.attributes.length} attribute(s)`;
  const deployBtn = document.createElement("button");
  deployBtn.textContent = "Deploy";
  const openBtn = document.createElement("button");
  openBtn.className = "btn-ghost";
  openBtn.textContent = "Edit";
  openBtn.onclick = () => openClEditor(`mode=library&id=${encodeURIComponent(lu.id)}`);
  const deleteBtn = document.createElement("button");
  deleteBtn.className = "btn-ghost";
  deleteBtn.textContent = "Delete";
  deleteBtn.title = "Deletes the saved LU from the GitHub library. A deployed LU in IFS is not touched.";
  deleteBtn.onclick = async () => {
    if (!confirm(`Delete "${lu.name}" from the GitHub library?\n\nThe saved definition is removed. An LU already deployed in IFS stays as it is.`)) return;
    deleteBtn.disabled = true;
    const response = await send({ type: "CL_DELETE", id: lu.id, masterPassword: "" });
    if (!response.ok) { deleteBtn.disabled = false; return showError(explainLocked(response), true); }
    showNotice(`Deleted "${lu.name}" from the library.`);
    await refreshClLibrary();
  };
  head.append(name, count, deployBtn, openBtn, deleteBtn);

  const form = document.createElement("div");
  form.hidden = true;
  const panel = {
    close() { form.hidden = true; deployBtn.textContent = "Deploy"; if (clOpenForm === panel) clOpenForm = null; }
  };
  deployBtn.onclick = () => {
    if (!form.hidden) return panel.close();
    if (clOpenForm) clOpenForm.close();
    form.hidden = false;
    deployBtn.textContent = "Close";
    clOpenForm = panel;
    renderClDeployForm(form, () => [lu], { send, onClose: () => panel.close(), onError: (message) => showError(message, true) });
  };
  li.append(head, form);
  return li;
}

let clLibraryLus = [];

function renderClLibrary() {
  const list = document.getElementById("clLibraryList");
  const needle = document.getElementById("clLibrarySearch").value.trim().toLowerCase();
  list.innerHTML = "";
  clOpenForm = null;
  const shown = clLibraryLus.filter((lu) => lu.name.toLowerCase().includes(needle));
  clHint("clLibraryHint", !clLibraryLus.length ? "No saved LUs yet — New LU creates one." : shown.length ? "" : "No LUs match.");
  for (const lu of shown) list.appendChild(buildClLibraryRow(lu));
}

async function refreshClLibrary() {
  const list = document.getElementById("clLibraryList");
  clHint("clLibraryHint", "Loading…");
  const response = await send({ type: "CL_LIBRARY", masterPassword: "" });
  list.innerHTML = "";
  clOpenForm = null;
  clLibraryLus = [];
  if (!response.ok) return clHint("clLibraryHint", `${explainLocked(response)} (GitHub settings are in Settings.)`);
  clLibraryLus = response.lus;
  renderClLibrary();
}

async function createClModule(baseUrl, name, btn) {
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    const designer = await send({ type: "GET_DESIGNER_STATUS" });
    const blocked = designer && designer.ok !== false ? designerBlockReason(designer) : "";
    if (blocked) return showError(blocked, true);
    btn.textContent = "Creating & activating…";
    const projection = CustomLuModel.projectionName(name);
    const response = await createAndActivateModule(baseUrl, projection);
    if (response) showNotice(`Module ${projection} created & activated in the open flow.`);
  } catch (err) {
    showError(err && err.message ? err.message : String(err), true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Module";
  }
}

function buildClEnvRow(baseUrl, lu) {
  const li = document.createElement("li");
  li.className = "qr-item";
  const head = document.createElement("div");
  head.className = "qr-head";
  const name = document.createElement("span");
  name.className = "qr-name";
  name.textContent = lu.name;
  const addBtn = document.createElement("button");
  addBtn.textContent = "Add attributes";
  addBtn.onclick = () => openClEditor(`mode=existing&baseUrl=${encodeURIComponent(baseUrl)}&lu=${encodeURIComponent(lu.name)}`);
  const moduleBtn = document.createElement("button");
  moduleBtn.textContent = "Module";
  moduleBtn.onclick = () => createClModule(baseUrl, lu.name, moduleBtn);
  const pick = document.createElement("input");
  pick.type = "checkbox";
  pick.className = "cl-env-pick";
  pick.dataset.lu = lu.name;
  pick.setAttribute("aria-label", `Include ${lu.name} in the Flow module`);
  pick.onchange = updateClModuleBar;
  head.append(pick, name, addBtn, moduleBtn);
  li.appendChild(head);
  return li;
}

const pickedEnvLus = () => [...document.querySelectorAll("#clEnvList .cl-env-pick")].filter((c) => c.checked).map((c) => c.dataset.lu);

function updateClModuleBar() {
  const all = [...document.querySelectorAll("#clEnvList .cl-env-pick")];
  const picked = all.filter((c) => c.checked).length;
  document.getElementById("clModuleBar").hidden = !all.length;
  document.getElementById("clModuleAll").checked = !!all.length && picked === all.length;
  document.getElementById("clModuleBtn").disabled = !picked;
}

/** Builds or updates the Flow module straight from the ticked LUs of the chosen instance (no import, no deploy). */
async function buildClModuleFromEnvironment() {
  const baseUrl = document.getElementById("clInstanceSelect").value;
  const luNames = pickedEnvLus();
  const name = document.getElementById("clModuleName").value.trim();
  const result = document.getElementById("clModuleResult");
  const button = document.getElementById("clModuleBtn");
  if (!baseUrl || !luNames.length) return;
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) { result.textContent = "Module name: letters, digits and _ only, starting with a letter."; result.hidden = false; return; }
  const requested = name === "FlowProperties" ? undefined : name; // other names may be hand-made modules: the LU blocks are appended
  button.disabled = true;
  result.hidden = false;
  result.textContent = "Checking Flow…";
  try {
    const ready = await send({ type: "CL_FLOW_PROPERTIES_PREFLIGHT", moduleName: requested });
    if (!ready.ok) { result.textContent = explainLocked(ready); return; }
    result.textContent = `Generating code for ${luNames.length} LU(s)…`;
    const response = await send({ type: "CL_FLOW_PROPERTIES_MODULE", baseUrl, luNames, moduleName: requested, masterPassword: "" });
    if (!response.ok) { result.textContent = `✗ Module ${name} — ${explainLocked(response)}`; return; }
    const lines = [response.included.length
      ? `✓ Module ${name} updated with ${response.included.join(", ")} (${response.lus.length} LU(s) in it).`
      : `✗ Module ${name} — no LU could be added; nothing was changed.`];
    if (response.recovered && response.recovered.length) lines.push(`ℹ Restored from its last committed version: ${response.recovered.join(", ")}.`);
    if (response.refreshed && response.refreshed.length) lines.push(`ℹ Regenerated with create/update/delete functions: ${response.refreshed.join(", ")}.`);
    for (const f of response.failed || []) lines.push(`⚠ ${f.lu} not added: ${f.message}`);
    result.textContent = lines.join("\n");
    result.style.whiteSpace = "pre-line";
  } catch (err) {
    result.textContent = err && err.message ? err.message : String(err);
  } finally {
    updateClModuleBar();
  }
}

let clEnvToken = 0; // a slow answer for a previously chosen instance is ignored
async function refreshClEnvironment() {
  const select = document.getElementById("clInstanceSelect");
  const list = document.getElementById("clEnvList");
  const token = ++clEnvToken;
  list.innerHTML = "";
  updateClModuleBar();
  if (!select.value) return clHint("clEnvHint", "");
  const baseUrl = select.value;
  const origin = new URL(baseUrl).origin;
  // The change event is the user gesture chrome.permissions.request needs; ask before any other await.
  const granted = await new Promise((resolve) => chrome.permissions.request({ origins: [origin + "/*"] }, resolve));
  if (token !== clEnvToken) return;
  if (!granted) return clHint("clEnvHint", `Permission for ${origin} was not granted — can't read its Custom LUs.`);
  clHint("clEnvHint", "Loading…");
  const response = await send({ type: "CL_ENV_LIST", baseUrl, masterPassword: "" });
  if (token !== clEnvToken) return;
  if (!response.ok) return clHint("clEnvHint", explainLocked(response));
  clHint("clEnvHint", response.lus.length ? "" : "No Custom LUs on this instance yet.");
  for (const lu of response.lus) list.appendChild(buildClEnvRow(baseUrl, lu));
  document.getElementById("clModuleResult").hidden = true;
  updateClModuleBar();
}

async function fillClInstances() {
  const select = document.getElementById("clInstanceSelect");
  const previous = select.value;
  const response = await send({ type: "LIST_INSTANCES" });
  select.innerHTML = "";
  if (!response.ok) return clHint("clEnvHint", response.error);
  const instances = response.instances.slice().sort((a, b) => a.name.localeCompare(b.name));
  if (!instances.length) { select.hidden = true; return clHint("clEnvHint", "No IFS instances yet — add one in Settings."); }
  select.hidden = false;
  select.append(new Option("Choose an IFS instance…", ""));
  for (const instance of instances) select.append(new Option(instance.name, instance.baseUrl));
  if (instances.some((i) => i.baseUrl === previous)) select.value = previous;
}

/** "Load Flow Properties" is always visible; it is enabled when the Flow organisation has a FlowProperties module,
 *  otherwise a line below the buttons says why not (no Flow Designer tab / not signed in / no module). */
async function refreshClLoadFlowProps() {
  const button = document.getElementById("clLoadFlowPropsBtn");
  const hint = document.getElementById("clLoadFlowPropsHint");
  let reason = "";
  try {
    const probe = await send({ type: "CL_FLOW_PROPERTIES_LOAD", probe: true });
    if (!probe || !probe.ok) reason = `Load Flow Properties needs Flow: open a Flow Designer tab and sign in, then press Refresh. (${(probe && probe.error) || "no answer"})`;
    else if (!probe.exists) reason = "Load Flow Properties is off: no FlowProperties module exists in your Flow organisation yet.";
  } catch (err) {
    reason = `Load Flow Properties needs Flow: open a Flow Designer tab and sign in, then press Refresh. (${err && err.message ? err.message : err})`;
  }
  button.disabled = !!reason;
  button.title = reason;
  hint.textContent = reason;
  hint.hidden = !reason;
}

function refreshCustomLus() {
  clLoadedOnce = true;
  refreshClLoadFlowProps();
  refreshClLibrary();
  fillClInstances();
}

function initCustomLusPanel() {
  chrome.runtime.onMessage.addListener((message) => { if (message && message.type === "CL_LIBRARY_CHANGED" && clLoadedOnce) refreshClLibrary(); });
  document.getElementById("clNewBtn").onclick = () => openClEditor("mode=new");
  document.getElementById("clImportBtn").onclick = () => openClEditor("mode=import");
  document.getElementById("clLoadFlowPropsBtn").onclick = () => openClEditor("mode=import&load=module");
  document.getElementById("clModuleAll").onchange = (e) => {
    document.querySelectorAll("#clEnvList .cl-env-pick").forEach((c) => { c.checked = e.target.checked; });
    updateClModuleBar();
  };
  document.getElementById("clModuleBtn").onclick = buildClModuleFromEnvironment;
  document.getElementById("clLibrarySearch").oninput = renderClLibrary;
  document.getElementById("clRefreshBtn").onclick = () => { refreshClLibrary(); refreshClEnvironment(); refreshClLoadFlowProps(); };
  document.getElementById("clInstanceSelect").onchange = refreshClEnvironment;
}
