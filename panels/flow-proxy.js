// Settings: Direct or Via Flow endpoint per IFS instance, plus the setup assistant for the Flow side.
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
      ? `Via Flow. Endpoint ${i.flowProxy && i.flowProxy.url ? "set" : "not set"}, access key ${i.flowProxyKey ? "saved" : "not saved"}. Buddy does not call IFS directly for this instance.`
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

  $("fpAdd").addEventListener("click", async () => {
    const r = await actionOrShowError({ type: "FP_SAVE_INSTANCE", baseUrl: $("fpNewUrl").value, name: $("fpNewName").value });
    if (r) { showNotice("Instance added. Set up its endpoint below."); $("fpNewUrl").value = ""; $("fpNewName").value = ""; await refreshInstances(); }
  });

  let setup = null;
  function renderState(r) {
    setup = r;
    const st = r.state;
    const li = (t) => `<li>${t}</li>`;
    $("fpState").innerHTML = [
      li(`Package ${$("fpPackage").value.trim()}: ${st.packageId ? "exists" : "missing"}`),
      li(`Module NbIfsProxy: ${{ missing: "missing", current: "up to date", outdated: "OLDER than this Buddy's (not changed by the setup)", unknown: "could not be compared" }[st.moduleState]}`),
      li(`Flow: ${st.component ? "exists" : "missing"}`),
      li(`Automation: ${st.automation ? "exists" : "missing"}`),
      li(`Webhook (${(r.environments.find((e) => e.id === r.envId) || {}).name || "environment"}): ${st.webhookUrl ? "on" : "off"}`)
    ].join("");
    const fill = (id, items, cur) => { const s = $(id); s.innerHTML = ""; items.forEach((x) => { const o = document.createElement("option"); o.value = x.id; o.textContent = x.name; s.appendChild(o); }); if (cur) s.value = cur; s.hidden = false; };
    fill("fpConnector", r.connectors, (r.connectors.find((c) => /ifs/i.test(c.name)) || {}).id);
    fill("fpEnv", r.environments, r.envId);
    $("fpRun").hidden = false;
    $("fpEnv").dispatchEvent(new Event("change"));
  }
  $("fpEnv").addEventListener("change", () => {
    const e = setup && setup.environments.find((x) => x.id === $("fpEnv").value);
    $("fpProdRow").hidden = !(e && e.isProduction);
  });

  $("fpCheck").addEventListener("click", (e) => busy(e.target, "Checking...", "fpMsg", async () => {
    const r = await call({ type: "FP_SETUP_STATE", packageName: $("fpPackage").value.trim(), envId: setup ? $("fpEnv").value : undefined }, "fpMsg");
    if (r) renderState(r);
  }));

  $("fpRun").addEventListener("click", (e) => busy(e.target, "Setting up...", "fpMsg", async () => {
    const i = selected();
    if (!i) { $("fpMsg").textContent = "Select an IFS instance above first (the setup stores the endpoint address on it)."; return; }
    const r = await call({ type: "FP_SETUP_RUN", packageName: $("fpPackage").value.trim(), baseUrl: i.baseUrl, connectorId: $("fpConnector").value, envId: $("fpEnv").value, confirmProduction: $("fpProd").checked }, "fpMsg");
    if (!r) return;
    $("fpLog").textContent = r.steps.join("\n");
    $("fpKeyHelp").hidden = !r.webhookUrl;
    if (r.needsUpdate) showError("The module in Flow is older than this Buddy's. Nothing was changed; updating it is not part of this setup yet.");
    else if (r.webhookUrl) { showNotice("Flow side is ready. The endpoint address was saved on the instance. Now create the access key."); await refreshInstances(); }
  }));

  // refreshInstances() rebuilds currentInstances; follow it.
  const orig = refreshInstances;
  refreshInstances = async function () { await orig.apply(this, arguments); fillInstances(); };
  refreshInstances();
})();
