/** Instance → permission sets → Deploy for Custom LUs, used by the editor page and the side panel.
 *  Shows one result line per LU (green = deployed, red = the IFS error verbatim) with a Module
 *  button that creates the Flow module through the shared createAndActivateModule. */
function renderClDeployForm(container, getLus, { send, onError, onClose, moduleFromPanelOnly, offerFlowPropertiesModule }) {
  container.innerHTML = "";
  container.classList.add("deploy-form");

  const actions = document.createElement("div");
  actions.className = "deploy-actions";
  const deployBtn = document.createElement("button");
  deployBtn.className = "btn-primary";
  deployBtn.textContent = "Deploy";
  deployBtn.disabled = true;
  actions.appendChild(deployBtn);
  // Optional Flow module for the deployed LUs: a new org-level module, or an existing one to add them to.
  const DEFAULT_MODULE = "FlowProperties";
  const moduleBox = document.createElement("div");
  moduleBox.className = "cl-module";
  const moduleHead = document.createElement("div");
  moduleHead.className = "section-head";
  moduleHead.append("Flow module (optional)");
  const moduleTip = document.createElement("span");
  moduleTip.className = "info-tip";
  moduleTip.dataset.tip = "After the deploy, adds each deployed LU's readable Set with its create, update and delete functions to a Flow module in the organisation's App Library. Pick a new module (it is created) or an existing one (the LU functions are added; its own code stays). Needs a Flow Designer tab opened once.";
  moduleHead.appendChild(moduleTip);
  const moduleSelect = document.createElement("select");
  const moduleName = document.createElement("input");
  moduleName.type = "text";
  moduleName.placeholder = "New module name";
  moduleName.value = DEFAULT_MODULE;
  moduleName.hidden = true;
  const moduleHint = document.createElement("p");
  moduleHint.className = "lu-note";
  moduleHint.hidden = true;
  moduleBox.append(moduleHead, moduleSelect, moduleName, moduleHint);
  const NONE = "none";
  const NEW = "new";
  let preferred = null; // set by the editor after "Load Flow Properties": the module to pick once it is in the list
  const fillModuleSelect = (modules) => {
    const keep = (preferred && modules.includes(preferred) ? `existing:${preferred}` : null) || moduleSelect.value || (offerFlowPropertiesModule ? NEW : NONE);
    moduleSelect.innerHTML = "";
    moduleSelect.append(new Option("No module", NONE), new Option("New module…", NEW));
    for (const name of modules) moduleSelect.append(new Option(`Existing: ${name}`, `existing:${name}`));
    moduleSelect.value = [...moduleSelect.options].some((o) => o.value === keep) ? keep : NONE;
    moduleName.hidden = moduleSelect.value !== NEW;
  };
  let knownModules = [];
  const fillKnown = (modules) => { knownModules = modules; fillModuleSelect(modules); };
  fillModuleSelect([]);
  moduleSelect.onchange = () => { moduleName.hidden = moduleSelect.value !== NEW; };
  (async () => {
    const response = await send({ type: "CL_FLOW_MODULES_LIST" });
    if (response && response.ok) return fillKnown(response.modules);
    moduleHint.textContent = `Existing modules couldn't be read${response && response.error ? `: ${response.error}` : ""} — a new module still works once a Flow Designer tab has been opened.`;
    moduleHint.hidden = false;
  })();
  /** { name, isNew } of the chosen module, null for "No module", or { error } for an invalid new name. */
  function chosenModule() {
    if (moduleSelect.value === NONE) return null;
    if (moduleSelect.value.startsWith("existing:")) return { name: moduleSelect.value.slice("existing:".length), isNew: false };
    const name = moduleName.value.trim();
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) return { error: "Module name: letters, digits and _ only, starting with a letter." };
    return { name, isNew: true };
  }
  if (onClose) {
    const closeBtn = document.createElement("button");
    closeBtn.className = "btn-ghost";
    closeBtn.textContent = "Close";
    closeBtn.onclick = onClose;
    actions.appendChild(closeBtn);
  }
  let deploying = false;
  // Deploy is available whenever an instance is chosen and nothing runs. Not tied to the permission-set list
  // loading, so no other action (check, import, reload of the list) can leave it stuck off.
  const syncDeploy = () => { deployBtn.disabled = deploying || !picker.baseUrl(); };
  const results = document.createElement("ul");
  results.className = "cl-results";

  let resetCheck = () => {}; // set below, once the permission check section exists
  const picker = renderPermissionPicker(container, {
    send,
    onError,
    emptySetsText: "No customer permission sets on this instance — the LU deploys without grants.",
    onChange: (ready) => { syncDeploy(); results.innerHTML = ""; if (!ready) resetCheck(); }
  });
  // Import-mode options: skip LUs that already match IFS, or only update the Flow module (no LU is touched).
  const optionsBox = document.createElement("div");
  optionsBox.className = "cl-module";
  optionsBox.hidden = !offerFlowPropertiesModule;
  const checkbox = (text, tip) => {
    const label = document.createElement("label");
    label.className = "checkbox-row";
    const input = document.createElement("input");
    input.type = "checkbox";
    label.append(input, " ", text);
    if (tip) { const t = document.createElement("span"); t.className = "info-tip"; t.dataset.tip = tip; label.append(" ", t); }
    return { label, input };
  };
  const onlyChangedOpt = checkbox("Only deploy LUs with changes", "Skips an LU that already exists on the instance with all its attributes, approved and published. Its module functions are still updated when a module is chosen.");
  const moduleOnlyOpt = checkbox("Only update the Flow module (don't deploy the LUs)", "Nothing is created or changed in IFS: the module is generated from the projections that already exist on the instance.");
  const moduleOnlyWarning = document.createElement("p");
  moduleOnlyWarning.className = "cl-warning";
  moduleOnlyWarning.textContent = "⚠ The LUs are not created or changed in IFS. An LU that does not exist on this instance yet cannot be added to the module and is reported as not added.";
  moduleOnlyWarning.hidden = true;
  moduleOnlyOpt.input.onchange = () => {
    moduleOnlyWarning.hidden = !moduleOnlyOpt.input.checked;
    onlyChangedOpt.input.disabled = moduleOnlyOpt.input.checked;
    deployBtn.textContent = moduleOnlyOpt.input.checked ? "Update module" : "Deploy";
  };
  optionsBox.append(onlyChangedOpt.label, moduleOnlyOpt.label, moduleOnlyWarning);
  // Permission check: every REST call the LU generator makes against the instance, compared with the
  // permissions of the IAM client user the extension signs in as (the same compare/apply as the Permission Check tab).
  const checkBox = document.createElement("div");
  checkBox.className = "cl-module";
  const checkHead = document.createElement("div");
  checkHead.className = "section-head";
  checkHead.append("Required permissions");
  const checkTip = document.createElement("span");
  checkTip.className = "info-tip";
  checkTip.dataset.tip = "Checks that the IAM client user this extension signs in to the instance with may use every projection the LU generator calls (EntityConfigHandling, PermissionSetHandling, ProjectionExplorer and the LU's own projection when rows or a module are used). Missing grants can be added to a permission set from here.";
  checkHead.appendChild(checkTip);
  const checkUser = document.createElement("input");
  checkUser.type = "text";
  checkUser.placeholder = "IAM client user (detected on check)";
  checkUser.autocomplete = "off";
  const checkUsers = document.createElement("datalist");
  checkUsers.id = `clCheckUsers${Math.random().toString(36).slice(2, 8)}`;
  checkUser.setAttribute("list", checkUsers.id);
  const checkBtn = document.createElement("button");
  checkBtn.textContent = "Check required permissions";
  const checkHint = document.createElement("p");
  checkHint.className = "lu-note";
  checkHint.hidden = true;
  const checkOut = document.createElement("div");
  checkOut.hidden = true;
  const setCheckHint = (text) => { checkHint.textContent = text || ""; checkHint.hidden = !text; };
  checkBox.append(checkHead, checkUser, checkUsers, checkBtn, checkHint, checkOut);
  const pcCompare = createPcCompare({ out: checkOut, send, hint: setCheckHint });
  let detected = null; // { baseUrl, user } of the last detection
  checkBtn.onclick = async () => {
    syncDeploy();
    const baseUrl = picker.baseUrl();
    if (!baseUrl) return setCheckHint("Choose an IFS instance first.");
    const origin = new URL(baseUrl).origin;
    // Must run inside the click's user gesture, before any other await.
    const allowed = picker.modeOf(baseUrl) === "flow" ? true : await new Promise((resolve) => chrome.permissions.request({ origins: [origin + "/*"] }, resolve)); // Via Flow: Buddy never contacts this IFS itself
    if (!allowed) return setCheckHint(`Permission for ${origin} was not granted.`);
    checkBtn.disabled = true;
    try {
      if (!detected || detected.baseUrl !== baseUrl) {
        setCheckHint("Finding the IAM client user…");
        const who = await send({ type: "CL_IAM_USER", baseUrl, masterPassword: "" });
        if (!who.ok) return setCheckHint(explainLocked(who));
        checkUsers.innerHTML = "";
        for (const u of who.users) checkUsers.append(new Option(u.name === u.id ? u.id : `${u.id} — ${u.name}`, u.id));
        detected = { baseUrl, user: who.user };
        if (who.user) checkUser.value = who.user;
        else if (who.viaFlow) { checkUser.value = ""; return setCheckHint("This instance is Via Flow, so Buddy cannot read the IFS user from a token. Pick the IFS user that the Flow IFS connector signs in as (the list has the active IFS users), then check again."); }
        else { checkUser.value = ""; return setCheckHint(`Could not tell which IFS user the client "${who.clientId || ""}" runs as (tried: ${who.candidates.join(", ") || "nothing"}). Enter the user and check again.`); }
      }
      const user = checkUser.value.trim();
      if (!user) return setCheckHint("Enter the IFS user of the IAM client.");
      const module = chosenModule();
      const lus = getLus(); // null while the form is incomplete: then only the LU-independent calls are checked
      clearError(true);
      const required = LuPermissions.requiredProjections({ lus: lus || [], permissionSetIds: picker.selectedIds(), withModule: !!(module && !module.error) });
      await pcCompare.run({ baseUrl, required, user, fromClick: false });
    } finally {
      checkBtn.disabled = false;
      syncDeploy();
    }
  };
  resetCheck = () => { detected = null; checkOut.hidden = true; checkOut.innerHTML = ""; setCheckHint(""); };
  container.append(optionsBox, moduleBox, checkBox, actions, results);

  function summary(outcome) {
    if (outcome.unchanged) return "already up to date, skipped";
    const parts = [];
    parts.push(outcome.createdLu ? "LU created" : "LU existed");
    parts.push(outcome.created.length ? `${outcome.created.length} attribute(s) added` : "no new attributes");
    if (outcome.published) parts.push("approved & published");
    if (outcome.data) parts.push(`${outcome.data.inserted} row(s) inserted${outcome.data.failed ? `, ${outcome.data.failed} failed` : ""}`);
    if (outcome.granted.length) parts.push(`granted to ${outcome.granted.join(", ")}`);
    return parts.join(" · ");
  }

  async function createModule(baseUrl, name, btn) {
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const designer = await send({ type: "GET_DESIGNER_STATUS" });
      const blocked = designer && designer.ok !== false ? designerBlockReason(designer) : "";
      if (blocked) return onError(blocked);
      btn.textContent = "Creating & activating…";
      const projection = CustomLuModel.projectionName(name);
      const response = await createAndActivateModule(baseUrl, projection);
      if (response) btn.insertAdjacentText("afterend", ` ✓ Module ${projection} created & activated in the open flow.`);
    } catch (err) {
      onError(err && err.message ? err.message : String(err));
    } finally {
      btn.disabled = false;
      btn.textContent = "Module";
    }
  }

  function renderResults(list, baseUrl) {
    results.innerHTML = "";
    for (const r of list) {
      const li = document.createElement("li");
      if (r.ok) {
        li.className = "banner banner-deployed";
        li.setAttribute("role", "status");
        li.textContent = `✓ ${r.name} on ${picker.instanceLabel(baseUrl)} — ${summary(r.outcome)}.`;
        for (const g of r.outcome.grantErrors || []) {
          const warn = document.createElement("div");
          warn.className = "cl-warning";
          warn.textContent = `⚠ Not granted to ${g.role}: ${g.message}`;
          li.appendChild(warn);
        }
        for (const e of (r.outcome.data && r.outcome.data.errors) || []) {
          const warn = document.createElement("div");
          warn.className = "cl-warning";
          warn.textContent = `⚠ Row data: ${e}`;
          li.appendChild(warn);
        }
        for (const m of r.outcome.mismatches) {
          const warn = document.createElement("div");
          warn.className = "cl-warning";
          warn.textContent = `⚠ ${m.message}`;
          li.appendChild(warn);
        }
        const luUrl = typeof IfsLinks !== "undefined" && IfsLinks.ifsObjectUrl(baseUrl, "customLu", { lu: r.name });
        if (luUrl) {
          const a = document.createElement("a");
          a.href = luUrl;
          a.target = "_blank";
          a.rel = "noopener";
          a.textContent = `Open ${r.name} in IFS ↗`;
          a.style.display = "block";
          li.appendChild(a);
        }
        if (moduleFromPanelOnly) {
          const hint = document.createElement("div");
          hint.className = "lu-note";
          hint.textContent = "Create the Flow module from the side panel's Custom LUs list — it needs the Flow Designer tab active.";
          li.appendChild(hint);
        } else {
          const moduleBtn = document.createElement("button");
          moduleBtn.textContent = "Module";
          moduleBtn.onclick = () => createModule(baseUrl, r.name, moduleBtn);
          li.appendChild(moduleBtn);
        }
      } else {
        li.className = "banner banner-error";
        li.setAttribute("role", "alert");
        li.textContent = `✗ ${r.name} — ${r.error}`;
      }
      results.appendChild(li);
    }
  }

  /** One "waiting / current step" line per LU while the background deploys them in order. */
  function renderProgress(lus) {
    results.innerHTML = "";
    const lines = lus.map((lu) => {
      const li = document.createElement("li");
      li.className = "banner";
      li.setAttribute("role", "status");
      li.textContent = `${String(lu.name || "").trim()} — waiting…`;
      results.appendChild(li);
      return li;
    });
    // Earlier LUs may have succeeded or failed; the final result lines replace all of this.
    return (p) => {
      lines.slice(0, p.index).forEach((li, i) => { li.textContent = `${String(lus[i].name || "").trim()} — finished.`; });
      const li = lines[p.index];
      if (li) li.textContent = `⏳ ${p.name} (${p.index + 1}/${p.total}) — ${p.step}…`;
    };
  }

  /** Org-level Flow module (new or existing) with the readable Set of every LU that deployed in this run. */
  async function buildFlowPropertiesModule(baseUrl, deployResults, module) {
    const label = module.name;
    // The default FlowProperties module keeps its own rules (must be ours); every other name is "picked".
    const requested = module.name === DEFAULT_MODULE ? undefined : module.name;
    const luNames = deployResults.filter((r) => r.ok).map((r) => r.name);
    const li = document.createElement("li");
    li.className = "banner";
    li.setAttribute("role", "status");
    results.appendChild(li);
    const skipped = deployResults.filter((r) => !r.ok).map((r) => r.name);
    if (!luNames.length) {
      li.textContent = `Module ${label}: no LU deployed, nothing to add.`;
      return;
    }
    li.textContent = `⏳ Module ${label}: generating code for ${luNames.length} LU(s)…`;
    deploying = true;
    syncDeploy();
    let response;
    try {
      response = await send({ type: "CL_FLOW_PROPERTIES_MODULE", baseUrl, luNames, moduleName: requested, masterPassword: "" });
    } finally {
      deploying = false;
      syncDeploy();
    }
    if (!response.ok) {
      li.className = "banner banner-error";
      li.setAttribute("role", "alert");
      li.textContent = `✗ Module ${label} — ${explainLocked(response)}`;
      return;
    }
    const ok = response.included.length > 0;
    li.className = ok ? "banner banner-deployed" : "banner banner-error";
    li.textContent = ok
      ? `✓ Module ${label} ${module.isNew ? "created or updated" : "updated"} with ${response.included.join(", ")} (${response.lus.length} LU(s) in it).`
      : `✗ Module ${label} — no LU could be added; nothing was changed.`;
    if (ok && response.refreshed && response.refreshed.length) {
      const note = document.createElement("div");
      note.className = "cl-warning";
      note.textContent = `ℹ Regenerated with create/update/delete functions (they had read access only): ${response.refreshed.join(", ")}.`;
      li.appendChild(note);
    }
    if (ok && response.recovered && response.recovered.length) {
      const note = document.createElement("div");
      note.className = "cl-warning";
      note.textContent = `ℹ The module's draft had lost ${response.recovered.length} earlier LU(s); restored from its last committed version: ${response.recovered.join(", ")}.`;
      li.appendChild(note);
    }
    for (const f of response.failed) {
      const warn = document.createElement("div");
      warn.className = "cl-warning";
      warn.textContent = `⚠ ${f.lu} not added: ${f.message}`;
      li.appendChild(warn);
    }
    if (skipped.length) {
      const note = document.createElement("div");
      note.className = "cl-warning";
      note.textContent = `Skipped (deploy failed): ${skipped.join(", ")}`;
      li.appendChild(note);
    }
  }

  deployBtn.onclick = async () => {
    const lus = getLus();
    if (!lus) return;
    clearError(true);
    const baseUrl = picker.baseUrl();
    const origin = new URL(baseUrl).origin;
    // Must run inside the click's user gesture, before any other await.
    const granted = await new Promise((resolve) => chrome.permissions.request({ origins: [origin + "/*"] }, resolve));
    if (!granted) return onError(`Permission for ${origin} was not granted — can't deploy there.`);
    const module = chosenModule();
    if (module && module.error) return onError(module.error);
    const moduleOnly = offerFlowPropertiesModule && moduleOnlyOpt.input.checked;
    if (moduleOnly && !module) return onError("Choose the Flow module to update (or untick “Only update the Flow module”).");
    if (module) {
      deploying = true;
      syncDeploy();
      deployBtn.textContent = "Checking Flow…";
      const ready = await send({ type: "CL_FLOW_PROPERTIES_PREFLIGHT", moduleName: module.name === DEFAULT_MODULE ? undefined : module.name });
      deploying = false;
      syncDeploy();
      deployBtn.textContent = moduleOnly ? "Update module" : "Deploy";
      if (!ready.ok) return onError(explainLocked(ready));
    }
    if (moduleOnly) {
      results.innerHTML = "";
      return buildFlowPropertiesModule(baseUrl, lus.map((l) => ({ name: String(l.name || "").trim(), ok: true })), module);
    }
    const showProgress = renderProgress(lus);
    const deployId = crypto.randomUUID();
    const onProgress = (message) => {
      if (message && message.type === "CL_DEPLOY_PROGRESS" && message.deployId === deployId) showProgress(message);
    };
    chrome.runtime.onMessage.addListener(onProgress);
    deploying = true;
    syncDeploy();
    deployBtn.textContent = "Deploying…";
    let response;
    try {
      response = await send({ type: "CL_DEPLOY", baseUrl, lus, permissionSetIds: picker.selectedIds(), masterPassword: "", deployId, onlyChanged: offerFlowPropertiesModule && onlyChangedOpt.input.checked });
    } finally {
      chrome.runtime.onMessage.removeListener(onProgress);
      deploying = false;
      syncDeploy();
      deployBtn.textContent = "Deploy";
    }
    if (!response.ok) {
      results.innerHTML = "";
      return onError(explainLocked(response));
    }
    renderResults(response.results, baseUrl);
    if (module) await buildFlowPropertiesModule(baseUrl, response.results, module);
  };
  /** Picks the existing module `name` (when the org has it) as the Flow module; applied as soon as the module list is known. */
  return {
    /** Re-evaluates the Deploy button (the editor calls it after it changed the form). */
    refresh: syncDeploy,
    /** Ticks or unticks "Only deploy LUs with changes" (ticked after Load Flow Properties; the user can untick it). */
    setOnlyChanged(on) {
      if (offerFlowPropertiesModule && !onlyChangedOpt.input.disabled) onlyChangedOpt.input.checked = !!on;
    },
    preferModule(name) {
      preferred = name;
      if (knownModules.includes(name)) fillModuleSelect(knownModules);
    }
  };
}
