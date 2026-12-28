// Settings > Flow connection: Direct or Via Flow endpoint per IFS instance, and the launcher of the setup guide.
(function () {
  const $ = (id) => document.getElementById(id);
  const selected = () => currentInstances.find((i) => i.baseUrl === $("fpInstance").value);

  // runAction() from common.js leaves the button disabled; these buttons are used repeatedly, so own helper.
  function busy(btn, label, statusId, fn) {
    const orig = btn.textContent;
    btn.disabled = true; btn.textContent = label;
    $(statusId).textContent = "";
    Promise.resolve().then(fn).catch((e) => { $(statusId).textContent = String(e && e.message || e); })
      .finally(() => { btn.disabled = false; btn.textContent = orig; });
  }
  async function call(message, statusId) {
    const r = await send(message);
    if (r && r.needsMasterPassword) refreshLockStatus();
    if (!r || !r.ok) { const m = (r && r.error) || "Something went wrong."; $(statusId).textContent = m; showError(m, true); return null; }
    clearError();
    return r;
  }

  function fillInstances() {
    const sel = $("fpInstance");
    const keep = sel.value || currentBaseUrl;
    sel.innerHTML = "";
    for (const i of currentInstances) {
      const o = document.createElement("option");
      o.value = i.baseUrl;
      o.textContent = `${i.name}${i.mode === "flow" ? " (via Flow)" : ""}`;
      sel.appendChild(o);
    }
    if (keep && currentInstances.some((i) => i.baseUrl === keep)) sel.value = keep;
    showInstance();
  }

  function showInstance() {
    const i = selected();
    $("fpBox").querySelectorAll("input[name=fpMode]").forEach((r) => { r.disabled = !i; });
    if (!i) { $("fpFlowFields").hidden = true; $("fpStatus").textContent = "Add an IFS instance above first."; return; }
    const flow = i.mode === "flow";
    $("fpModeFlow").checked = flow;
    $("fpModeDirect").checked = !flow;
    $("fpModeDirect").disabled = !i.encryptedSecret && !i.secretReset;
    $("fpFlowFields").hidden = !flow;
    $("fpUrl").value = (i.flowProxy && i.flowProxy.url) || "";
    $("fpKey").value = "";
    $("fpStatus").textContent = flow
      ? `Via Flow. IFS address ${i.baseUrl} (read from the endpoint). Endpoint ${i.flowProxy && i.flowProxy.url ? "set" : "not set"}, access key ${i.flowProxyKey ? "saved" : "not saved"}. Buddy does not call IFS directly for this instance.`
      : "Direct: Buddy calls IFS with the saved credentials.";
  }

  async function setMode(mode) {
    const i = selected();
    if (!i) return;
    const r = await actionOrShowError({ type: "FP_SET_CONNECTION", baseUrl: i.baseUrl, mode });
    if (r) { showNotice(mode === "flow" ? "This instance now goes via Flow." : "This instance is direct again."); refreshInstances(); }
    else showInstance();
  }
  $("fpModeDirect").addEventListener("change", () => setMode("direct"));
  $("fpModeFlow").addEventListener("change", () => setMode("flow"));
  $("fpInstance").addEventListener("change", showInstance);

  $("fpSave").addEventListener("click", async () => {
    const i = selected();
    if (!i) return;
    const url = $("fpUrl").value.trim();
    let origin;
    try { origin = new URL(url).origin + "/*"; } catch { showError("The endpoint address is not a valid URL."); return; }
    const granted = await new Promise((resolve) => chrome.permissions.request({ origins: [origin] }, resolve));
    if (!granted) { showError(`Permission for ${origin} was not granted, so Buddy cannot call the endpoint.`); return; }
    const r = await actionOrShowError({ type: "FP_SET_CONNECTION", baseUrl: i.baseUrl, mode: "flow", url, apiKey: $("fpKey").value.trim() || undefined, masterPassword: masterPasswordOf() });
    if (r) { showNotice("Connection saved."); refreshInstances(); }
  });

  $("fpTest").addEventListener("click", (e) => {
    const i = selected();
    if (!i) { $("fpStatus").textContent = "Select an IFS instance first."; return; }
    busy(e.target, "Testing...", "fpStatus", async () => {
      const r = await call({ type: "FP_TEST", baseUrl: i.baseUrl, masterPassword: masterPasswordOf() }, "fpStatus");
      if (r) { $("fpStatus").textContent = `Endpoint OK (${r.ms} ms). IFS version ${r.featureUpdate || "?"} / ${r.serviceUpdate || "?"}, read through Flow.`; }
    });
  });

  // Add an instance reached only through a Flow endpoint: name, endpoint and key; the IFS address comes from the endpoint.
  let addAttach = null;
  async function addFlowInstance() {
    const name = $("fpNewName").value.trim(), url = $("fpNewUrl").value.trim(), apiKey = $("fpNewKey").value.trim();
    const msg = $("fpAddMsg");
    msg.textContent = ""; $("fpAddChoice").hidden = true;
    if (!name) { msg.textContent = "Give the instance a name."; return; }
    let origin;
    try { origin = new URL(url).origin + "/*"; } catch { msg.textContent = "Enter the endpoint address Flow shows for the automation (it starts with https://)."; return; }
    if (!apiKey) { msg.textContent = "Paste the access key created in Flow."; return; }
    const granted = await new Promise((resolve) => chrome.permissions.request({ origins: [origin] }, resolve));
    if (!granted) { msg.textContent = `Permission for ${origin} was not granted, so Buddy cannot call the endpoint.`; return; }
    const btn = $("fpAdd"); btn.disabled = true; btn.textContent = "Checking the endpoint…";
    const r = await send({ type: "FP_ADD_FLOW_INSTANCE", name, url, apiKey, attachToExisting: addAttach ? true : undefined, mode: addAttach || undefined });
    btn.disabled = false; btn.textContent = "Add (Flow only)";
    if (!r.ok) { if (r.needsMasterPassword) refreshLockStatus(); msg.textContent = r.error || "Something went wrong."; return; }
    if (r.needsChoice) {
      $("fpAddChoice").hidden = false;
      $("fpAddChoiceText").textContent = `This endpoint reaches the existing instance ${r.existingName} (${r.baseUrl}). Add the Flow connection to it? You can then choose Direct or Via Flow. Nothing was saved yet.`;
      return;
    }
    addAttach = null;
    showNotice(r.attached ? `Flow connection added to ${r.name}.` : `Instance ${r.name} created. Its IFS address ${r.baseUrl} was read from the endpoint.`);
    $("fpNewName").value = ""; $("fpNewUrl").value = ""; $("fpNewKey").value = "";
    await refreshInstances();
    $("fpInstance").value = r.baseUrl; showInstance();
  }
  $("fpAdd").addEventListener("click", addFlowInstance);
  $("fpAttachFlow").addEventListener("click", () => { addAttach = "flow"; addFlowInstance(); });
  $("fpAttachDirect").addEventListener("click", () => { addAttach = "direct"; addFlowInstance(); });
  $("fpAttachCancel").addEventListener("click", () => { addAttach = null; $("fpAddChoice").hidden = true; });

  // The guide for the Flow side runs in its own window (flow-setup.html).
  $("fpOpenGuide").addEventListener("click", async () => {
    $("fpGuideHint").textContent = "";
    const url = chrome.runtime.getURL("flow-setup.html"); // no instance is passed on: the guide asks which one
    try { await chrome.windows.create({ url, type: "popup", width: 640, height: 820 }); }
    catch { window.open(url, "nbFlowSetup", "popup,width=640,height=820"); }
    $("fpGuideHint").textContent = "The guide is open in its own window. In its first step you choose the IFS instance it is for. When it is done, this page updates by itself.";
  });
  chrome.storage.onChanged.addListener((c, area) => { if (area === "local" && c.ifsInstances) refreshInstances(); });

  // refreshInstances() rebuilds currentInstances; follow it.
  const orig = refreshInstances;
  refreshInstances = async function () { await orig.apply(this, arguments); fillInstances(); };
  refreshInstances();
})();
