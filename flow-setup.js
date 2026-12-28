// Setup guide for IFS access via Flow: its own window, one step at a time, live feedback per part.
(() => {
  const $ = (id) => document.getElementById(id);
    const rawSend = (m) => new Promise((res) => chrome.runtime.sendMessage(m, (r) => res(chrome.runtime.lastError || !r ? { ok: false, error: (chrome.runtime.lastError && chrome.runtime.lastError.message) || "No answer from Buddy's background page." } : r)));
  // A locked credential store: show the unlock form in the guide, then repeat the same request and carry on.
  let unlockWaiters = null;
  function askUnlock() {
    const bar = $("fsUnlock");
    bar.hidden = false;
    bar.innerHTML = `<div><strong>Credentials are locked.</strong> Enter the master password to unlock them; the guide then continues.</div><div class="fs-actions"><input type="password" id="fsUnlockPw" placeholder="Master password" autocomplete="off" /><button class="btn-primary" id="fsUnlockGo">Unlock</button><span id="fsUnlockMsg" class="fs-msg"></span></div>`;
    const go = async () => {
      const pw = $("fsUnlockPw").value;
      if (!pw) { $("fsUnlockMsg").textContent = "Enter the master password first."; return; }
      $("fsUnlockMsg").textContent = "Unlocking…";
      const u = await rawSend({ type: "UNLOCK", masterPassword: pw });
      if (!u.ok) { $("fsUnlockMsg").textContent = u.error || "The master password was not accepted."; return; }
      bar.hidden = true; const w = unlockWaiters; unlockWaiters = null; w.forEach((f) => f());
    };
    $("fsUnlockGo").addEventListener("click", go);
    $("fsUnlockPw").addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    $("fsUnlockPw").focus();
  }
  const send = async (m) => {
    const r = await rawSend(m);
    if (!r.needsMasterPassword || m.type === "UNLOCK") return r;
    return new Promise((resolve) => {
      const first = !unlockWaiters; unlockWaiters = unlockWaiters || [];
      unlockWaiters.push(() => resolve(send(m)));
      if (first) askUnlock();
    });
  };
  let lastLocked = null; // the action to repeat once the credentials are unlocked
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const steps = [...document.querySelectorAll(".fs-step")];
  const S = { instances: [], inst: null, meta: null, nameEdited: false, orgId: null, orgName: "", check: null, connector: null, env: null, webhookUrl: null, pkg: "NovacuraBuddy", reached: 1, done: new Set(), failed: null };

  /** Plain words for the typical failures; the raw text always stays under Details. */
  function explain(raw, fromFlow) {
    const m = String(raw || "");
    if (/Url is not a absolute url/i.test(m)) return ["The IFS connector has no usable address when the automation runs.", "This usually means the chosen connector needs a signed-in user. Use the automation connector instead. If a flow with the other connector already exists in the package, Buddy will not change it: use a new package name in step 1, or change the connector in the flow by hand."];
    if (/No Novacura Flow session|open or interact/i.test(m)) return ["Buddy has no Flow session yet.", "Open a Flow page in this browser (a flow in the Designer, for example), click once on it, then try again."];
    if (/Flow organi[sz]ation|Open a Flow Designer or Flow page once/i.test(m)) return ["Buddy does not know your Flow organisation yet.", "Open any flow in the Designer once, then try again."];
    if (fromFlow && /\b(401|403)\b|unauthori[sz]ed|forbidden/i.test(m)) return ["Flow refused the request.", "Your Flow session may have expired, or your Flow account may not be allowed to do this. Reload the Flow page, sign in again, then try again."];
    if (fromFlow && /\b5\d\d\b/.test(m)) return ["Flow reported a problem on its side.", "Wait a minute and try again."];
    if (/failed to fetch|networkerror|network/i.test(m)) return ["Buddy could not reach Flow.", "Check your internet connection and that the Flow page is still open, then try again."];
    if (!fromFlow) return ["Buddy hit a problem.", "Try again. Parts that were already created are found again and skipped, so nothing is created twice. The message under Details says what happened; send it to whoever supports Buddy if it keeps failing."];
    return ["Flow answered with an error.", "Try again. Parts that were already created are found again and skipped, so nothing is created twice. If it keeps failing, send the details to whoever supports Buddy."];
  }
  function errorBox(el, headline, raw, retryBtnId, retryLabel, fromFlow) {
    const [what, todo] = explain(raw, fromFlow);
    el.hidden = false;
    el.innerHTML = `<div><strong>${esc(headline)}</strong> ${esc(what)}</div><div>${esc(todo)}</div>` +
      (retryBtnId ? `<div><button class="btn-primary" id="${retryBtnId}">${esc(retryLabel || "Try again")}</button></div>` : "") +
      `<details><summary>Details</summary><pre>${esc(raw)}</pre></details>`;
    return retryBtnId ? el.querySelector("#" + retryBtnId) : null;
  }

  function render() {
    steps.forEach((el, idx) => {
      const n = idx + 1, locked = n > S.reached, done = S.done.has(n), failed = S.failed === n;
      el.classList.toggle("is-locked", locked);
      el.classList.toggle("is-done", done && !failed);
      el.classList.toggle("is-failed", failed);
      el.classList.toggle("is-active", n === S.open && !locked);
      el.classList.toggle("is-open", n === S.open && !locked);
      el.querySelector(".fs-num").textContent = failed ? "!" : done ? "✓" : String(n);
      const sum = el.querySelector(".fs-sum");
      if (locked) sum.textContent = `finish step ${n - 1} first`; else if (!done) sum.textContent = "";
    });
  }
  function open(n) { S.open = n; S.reached = Math.max(S.reached, n); render(); }
  function finish(n, summary) {
    S.done.add(n); if (S.failed === n) S.failed = null;
    steps[n - 1].querySelector(".fs-sum").textContent = summary;
    open(n + 1);
  }
  steps.forEach((el, idx) => el.querySelector(".fs-step-head").addEventListener("click", () => { if (idx + 1 <= S.reached) open(idx + 1); }));

  // ---- which IFS instance (an existing one, or a new one whose address the endpoint tells us at the end)
  const instLabel = () => !S.inst ? "" : S.inst.isNew ? `${S.inst.name || "new instance"} (new)` : S.inst.name;
  function showInst() {
    document.querySelectorAll(".fs-inst").forEach((x) => { x.textContent = instLabel() ? `· ${instLabel()}` : ""; });
    $("fsSub").textContent = S.inst ? (S.inst.isNew ? `New IFS instance "${S.inst.name || "?"}": its address is read from the endpoint at the end.` : `IFS instance: ${S.inst.name} (${S.inst.baseUrl})`) : "";
  }
  function onInst() {
    const v = $("fsInst").value;
    S.inst = v === "__new__" ? { isNew: true, name: $("fsNewName").value.trim() } : S.instances.find((i) => i.baseUrl === v) ? { ...S.instances.find((i) => i.baseUrl === v) } : null;
    $("fsNewRow").hidden = !(S.inst && S.inst.isNew);
    if (S.inst && !S.inst.isNew && S.inst.flowProxy && S.inst.flowProxy.url && !S.webhookUrl) $("fsUrl").value = S.inst.flowProxy.url;
    showInst();
  }
  async function loadInstances() {
    const r = await send({ type: "LIST_INSTANCES" });
    S.instances = r.ok ? r.instances : [];
    $("fsInst").innerHTML = '<option value="">Choose an instance…</option>' + S.instances.map((i) => `<option value="${esc(i.baseUrl)}">${esc(i.name)} (${esc(i.baseUrl)})</option>`).join("") + '<option value="__new__">New instance…</option>';
    // Never preselected from Settings: the guide writes to the instance the user names here. Only the "module needs an update" bar passes one on (it is the one in question).
    const asked = new URLSearchParams(location.search).get("baseUrl");
    $("fsInst").value = asked && S.instances.some((i) => i.baseUrl === asked) ? asked : "";
    onInst();
  }
  $("fsInst").addEventListener("change", onInst);
  $("fsNewName").addEventListener("input", () => { S.nameEdited = true; onInst(); });

  // ---- organisation: the Designer's last organisation is only a suggestion, the user chooses
  async function loadOrgs() {
    const r = await send({ type: "FP_ORGS" });
    if (!r.ok) { const b = errorBox($("fsCheckErr"), "Buddy could not read your Flow organisations.", r.error, "fsOrgRetry", "Try again", r.service === "connect"); b.addEventListener("click", loadOrgs); return; }
    $("fsCheckErr").hidden = true;
    $("fsOrg").innerHTML = r.orgs.map((o) => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join("");
    if (r.lastOrgId && r.orgs.some((o) => o.id === r.lastOrgId)) $("fsOrg").value = r.lastOrgId;
    $("fsOrgNote").textContent = r.lastOrgId ? "Preselected: the organisation of the Flow page you used last. Make sure it is the right one." : "Choose the organisation the setup belongs in.";
    onOrg(true);
  }
  function onOrg(initial) {
    const sel = $("fsOrg");
    S.orgId = sel.value || null; S.orgName = (sel.selectedOptions[0] || {}).textContent || "";
    document.querySelectorAll(".fs-org").forEach((x) => { x.textContent = S.orgName; });
    if (!S.nameEdited) { $("fsNewName").value = S.orgName; if (S.inst && S.inst.isNew) onInst(); }
    if (!initial && S.reached > 1) { // another organisation: everything checked so far no longer applies
      S.done.clear(); S.reached = 1; S.check = null; S.failed = null; $("fsFound").innerHTML = ""; $("fsOrgOk").checked = false;
      steps.forEach((el) => { el.querySelector(".fs-sum").textContent = ""; });
      resetParts(); open(1);
    }
  }
  $("fsOrg").addEventListener("change", () => onOrg(false));

  // ---- step 1: check
  const found = (cls, icon, text, detail) => `<li class="fs-${cls}"><span class="fs-ico">${icon}</span><span>${esc(text)}${detail ? ` <span class="fs-detail">${esc(detail)}</span>` : ""}</span></li>`;
  async function check() {
    S.pkg = $("fsPackage").value.trim() || "NovacuraBuddy";
    if (!S.inst) { $("fsCheckMsg").textContent = "Choose the IFS instance (or New instance) first: the guide saves the endpoint on it."; return; }
    if (S.inst.isNew && !S.inst.name) { $("fsCheckMsg").textContent = "Give the new instance a name first."; return; }
    if (!S.orgId) { $("fsCheckMsg").textContent = "Choose the Flow organisation first."; return; }
    const btn = $("fsCheck");
    btn.disabled = true; btn.textContent = "Checking Flow…";
    $("fsCheckMsg").textContent = "Reading your Flow organisation (read only)…";
    $("fsCheckErr").hidden = true;
    const r = await send({ type: "FP_SETUP_STATE", orgId: S.orgId, packageName: S.pkg, envId: S.env || undefined });
    btn.disabled = false; btn.textContent = "Check Flow"; $("fsCheckMsg").textContent = "";
    if (!r.ok) { S.failed = 1; render(); const b = errorBox($("fsCheckErr"), "The check did not work.", r.error, "fsCheckRetry", undefined, r.service === "connect"); b.addEventListener("click", check); return; }
    S.failed = null; S.check = r;
    const st = r.state, envName = (r.environments.find((e) => e.id === r.envId) || {}).name || "the environment";
    const mod = st.moduleState;
    const items = [
      st.packageId ? found("ok", "✓", `Package ${S.pkg}`, "exists") : found("warn", "+", `Package ${S.pkg}`, "missing, Buddy will create it"),
      mod === "current" ? found("ok", "✓", "Module NbIfsProxy", "exists and is up to date")
        : mod === "missing" ? found("warn", "+", "Module NbIfsProxy", "missing, Buddy will create it")
        : mod === "outdated" ? found("warn", "!", "Module NbIfsProxy", "older than this Buddy's, can be updated in step 3")
        : found("warn", "?", "Module NbIfsProxy", "exists, could not be compared"),
      st.component ? found("ok", "✓", "Flow “Buddy IFS Proxy Read”", "exists") : found("warn", "+", "Flow “Buddy IFS Proxy Read”", "missing, Buddy will create it"),
      st.automation ? found("ok", "✓", "Automation", "exists") : found("warn", "+", "Automation", "missing, Buddy will create, commit and deploy it"),
      st.webhookUrl ? found("ok", "✓", `Webhook (${envName})`, "is on") : found("warn", "+", `Webhook (${envName})`, "is off, Buddy will switch it on")
    ];
    $("fsFound").innerHTML = items.join("");
    const missing = items.filter((x) => x.includes("fs-warn")).length;
    $("fsConnector").innerHTML = r.connectors.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("");
    const usedByFlow = st.component && st.component.connector && r.connectors.find((c) => c.id === st.component.connector.id); // the existing flow keeps its connector
    const ifsConn = usedByFlow || r.connectors.find((c) => /automation/i.test(c.name)) || r.connectors.find((c) => /ifs/i.test(c.name)); if (ifsConn) $("fsConnector").value = ifsConn.id;
    $("fsEnv").innerHTML = r.environments.map((e) => `<option value="${esc(e.id)}">${esc(e.name)}${e.isProduction ? " (production)" : ""}</option>`).join("");
    $("fsEnv").value = r.envId; onEnv(); $("fsOrgName").textContent = S.orgName;
    finish(1, `${S.orgName}: ` + (missing ? `${items.length - missing} of ${items.length} exist` : "everything exists"));
  }
  $("fsCheck").addEventListener("click", check);

  // ---- step 2: choose
  function onEnv() { const e = S.check && S.check.environments.find((x) => x.id === $("fsEnv").value); $("fsProdRow").hidden = !(e && e.isProduction); }
  $("fsEnv").addEventListener("change", onEnv);
  $("fsChosen").addEventListener("click", () => {
    const e = S.check.environments.find((x) => x.id === $("fsEnv").value);
    if (!$("fsOrgOk").checked) { $("fsChosenMsg").textContent = `Tick the box above to confirm the organisation (${S.orgName}).`; return; }
    if (e && e.isProduction && !$("fsProd").checked) { $("fsChosenMsg").textContent = "Tick the box above to confirm that you want to deploy to production."; return; }
    $("fsChosenMsg").textContent = "";
    S.connector = S.check.connectors.find((c) => c.id === $("fsConnector").value); S.env = e;
    if (!S.connector) { $("fsChosenMsg").textContent = "No IFS connector found in Flow. Create one in Flow first, then check again."; return; }
    $("fsKeyPkg").textContent = S.pkg; $("fsKeyEnv").textContent = e.name;
    document.querySelectorAll(".fs-ctx").forEach((x) => { x.textContent = `Instance ${instLabel()} · Organisation ${S.orgName} · Package ${S.pkg} · Environment ${e.name}`; });
    resetParts();
    finish(2, `${S.connector.name} · ${e.name}`);
  });

  // ---- step 3: create (live)
  const PARTS = [["package", "Package"], ["module", "Module NbIfsProxy"], ["flow", "Flow “Buddy IFS Proxy Read”"], ["automation", "Automation"], ["deploy", "Commit and deploy"], ["webhook", "Webhook"]];
  const WORDS = { found: ["ok", "✓", "already existed, left as it is"], created: ["ok", "✓", "created now"], committed: ["ok", "✓", "committed now"], skipped: ["ok", "–", "skipped"], running: ["running", "◐", "working…"], pending: ["pending", "○", "waiting"] };
  const partState = {};
  function resetParts() { PARTS.forEach(([k]) => { partState[k] = { status: "pending" }; }); drawParts(); }
  function drawParts() {
    $("fsParts").innerHTML = PARTS.map(([k, label]) => {
      const p = partState[k];
      if (p.status === "failed") return found("bad", "✕", label, "failed");
      const w = WORDS[p.status];
      return found(w[0], w[1], label, (p.status === "skipped" || p.status === "committed") && p.detail ? p.detail : w[2]);
    }).join("");
  }
  let runId = null;
  chrome.runtime.onMessage.addListener((m) => { if (m && m.type === "FP_PROGRESS" && m.runId === runId && partState[m.part]) { partState[m.part] = { status: m.status, detail: m.detail, service: m.service }; drawParts(); } });
  async function run(updateModule) {
    const btn = $("fsRun");
    btn.hidden = false; btn.disabled = true; btn.textContent = "Setting up…"; $("fsRunErr").hidden = true; $("fsRunMsg").textContent = "Please keep this window and your Flow tab open.";
    S.failed = null; render();
    resetParts(); runId = `${Date.now()}-${Math.random().toString(36).slice(2)}`; // only this run's progress is shown
    const r = await send({ type: "FP_SETUP_RUN", runId, updateModule: updateModule === true || undefined, orgId: S.orgId, packageName: S.pkg, connectorId: S.connector.id, envId: S.env.id, confirmProduction: !!$("fsProd").checked });
    btn.disabled = false; btn.textContent = "Start setup"; $("fsRunMsg").textContent = "";
    const failedPart = PARTS.find(([k]) => partState[k].status === "failed");
    if (!r.ok || failedPart) {
      S.failed = 3; render(); btn.hidden = true;
      const raw = (failedPart && partState[failedPart[0]].detail) || r.error;
      const fromFlow = failedPart ? partState[failedPart[0]].service === "connect" : r.service === "connect";
      const b = errorBox($("fsRunErr"), failedPart ? `${failedPart[1]} could not be set up.` : "The setup stopped.", raw, "fsRunRetry", "Try again from here", fromFlow);
      b.addEventListener("click", run);
      return;
    }
    if (r.connectorMismatch) {
      S.failed = 3; render(); btn.hidden = true;
      const el = $("fsRunErr"); el.hidden = false;
      el.innerHTML = `<div><strong>The flow in Flow uses another connector.</strong></div><div>The flow in Flow already uses the connector <strong>${esc(r.connectorMismatch.existing.name)}</strong>, you chose <strong>${esc(r.connectorMismatch.chosen.name)}</strong>. Nothing was changed. Use a new package name (step 1) or change the connector in the flow by hand.</div>`;
      return;
    }
    if (r.needsUpdate) {
      S.failed = 3; render(); btn.hidden = true;
      const el = $("fsRunErr"); el.hidden = false;
      el.innerHTML = `<div><strong>The Flow module is older than this Buddy needs.</strong></div><div>Update it. Nothing is deleted: the connector, the webhook address and the access key stay.</div><div><button class="btn-primary" id="fsUpdateModule">Update the module</button></div>`;
      el.querySelector("#fsUpdateModule").addEventListener("click", () => run(true));
      return;
    }
    if (r.updated) { S.webhookUrl = r.webhookUrl; S.meta = r.meta; PARTS.forEach(([k]) => { partState[k] = { status: "found" }; }); partState.module = { status: "committed", detail: "updated now" }; drawParts(); finish(3, "module updated"); $("fsUrl").value = r.webhookUrl || $("fsUrl").value; return; }
    if (!r.webhookUrl) { S.failed = 3; render(); errorBox($("fsRunErr"), "The webhook address is missing.", "Flow did not return a webhook address for the automation.", "fsRunRetry").addEventListener("click", run); return; }
    S.webhookUrl = r.webhookUrl; S.meta = r.meta;
    const vals = PARTS.map(([k]) => partState[k].status);
    finish(3, `${vals.filter((v) => v === "created" || v === "committed").length} created or committed, ${vals.filter((v) => v === "found").length} already there`);
    $("fsUrl").value = r.webhookUrl;
  }
  $("fsRun").addEventListener("click", run);

  // ---- step 4: key made by the user
  chrome.tabs.query({ url: "https://build.novacura.com/*" }).then((t) => { if (t[0]) { const o = new URL(t[0].url).origin; $("fsFlowLink").href = o + "/"; $("fsFlowLink").textContent = o.replace("https://", ""); } }, () => {});
  $("fsKeyMade").addEventListener("click", () => finish(4, "key created by you"));

  // ---- step 5: save + test
  async function save() {
    const url = $("fsUrl").value.trim(), key = $("fsKey").value.trim();
    const err = $("fsSaveErr"); err.hidden = true;
    let origin;
    try { origin = new URL(url).origin + "/*"; } catch { $("fsSaveMsg").textContent = "The endpoint address is not a valid URL."; return; }
    if (!key) { $("fsSaveMsg").textContent = "Paste the access key from Flow first."; return; }
    $("fsSaveMsg").textContent = "";
    const btn = $("fsSave"); btn.disabled = true; btn.textContent = "Saving and testing…";
    const done = () => { btn.disabled = false; btn.textContent = "Save and test"; };
    const lock = await send({ type: "GET_LOCK_STATUS" });
    if (lock.ok && lock.passwordSet && !lock.unlocked) {
      $("fsPwRow").hidden = false;
      if (!$("fsPw").value) { $("fsSaveMsg").textContent = "Enter your master password above: it encrypts the key."; done(); return; }
      const u = await send({ type: "UNLOCK", masterPassword: $("fsPw").value });
      if (!u.ok) { S.failed = 5; render(); errorBox(err, "The master password was not accepted.", u.error || "", null); done(); return; }
    }
    const granted = await new Promise((res) => chrome.permissions.request({ origins: [origin] }, res));
    if (!granted) { S.failed = 5; render(); errorBox(err, "Permission was not granted.", `Buddy needs permission to call ${origin}. Click Save and test again and allow it.`, null); done(); return; }
    let target = S.inst;
    const same = (a, b) => { try { return new URL(a).origin.toLowerCase() === new URL(b).origin.toLowerCase(); } catch { return false; } };
    const fail = (head, raw, retry) => { S.failed = 5; render(); const b = errorBox(err, head, raw, retry ? "fsSaveRetry" : null, retry); if (b) b.addEventListener("click", save); done(); };
    if (S.inst.isNew) {
      // the endpoint tells which IFS it reaches; Buddy creates the instance with that address
      const r = await send({ type: "FP_ADD_FLOW_INSTANCE", name: S.inst.name, url, apiKey: key, flowProxyMeta: S.meta || undefined, attachToExisting: S.attach || undefined, mode: S.attach });
      if (!r.ok) { fail("The instance could not be created.", r.error || "", "Try again"); return; }
      if (r.needsChoice) {
        S.failed = 5; render(); done();
        err.hidden = false;
        err.innerHTML = `<div><strong>This endpoint reaches the existing instance ${esc(r.existingName)}</strong> (${esc(r.baseUrl)}).</div><div>Add the Flow connection to it? You can then choose Direct or Via Flow. Nothing was saved yet.</div><div class="fs-actions"><button class="btn-primary" id="fsAttachFlow">Add it and use Via Flow</button><button class="btn-ghost" id="fsAttachDirect">Add it, keep Direct for now</button></div>`;
        err.querySelector("#fsAttachFlow").addEventListener("click", () => { S.attach = "flow"; save(); });
        err.querySelector("#fsAttachDirect").addEventListener("click", () => { S.attach = "direct"; save(); });
        return;
      }
      S.attach = null;
      target = { name: r.name, baseUrl: r.baseUrl };
      S.inst = target; showInst();
      if (r.attached && target.mode === undefined) target.mode = "attached";
    } else {
      // an existing instance: the endpoint must reach exactly this IFS
      const probe = await send({ type: "FP_PROBE", url, apiKey: key });
      if (!probe.ok) {
        const rejected = /\b(401|403)\b|access ?key/i.test(probe.error || "");
        S.failed = 5; render();
        const b = errorBox(err, rejected ? "The endpoint did not accept the key." : "The endpoint did not answer.", probe.error || "", "fsSaveRetry", "Try again");
        if (rejected) err.querySelector("div:nth-child(2)").textContent = `Check that the key was created for package ${S.pkg} and environment ${S.env ? S.env.name : "(the one you chose)"}, and that you pasted all of it. Nothing was saved.`;
        b.addEventListener("click", save); done(); return;
      }
      if (!probe.ifsOrigin) { fail("The endpoint did not say which IFS it reaches.", "The answer carried no IFS address. Nothing was saved. Update the NbIfsProxy module in Flow."); return; }
      if (!same(S.inst.baseUrl, probe.ifsOrigin)) {
        S.failed = 5; render(); err.hidden = false;
        err.innerHTML = `<div><strong>Wrong instance.</strong> This endpoint reaches <strong>${esc(probe.ifsOrigin)}</strong>, but the instance <strong>${esc(S.inst.name)}</strong> is <strong>${esc(S.inst.baseUrl)}</strong>. Nothing was saved.</div><div>Go back to step 1 and choose the matching instance or "New instance", or check that the connector in step 2 belongs to this IFS.</div>`;
        done(); return;
      }
      const saved = await send({ type: "FP_SET_CONNECTION", baseUrl: target.baseUrl, mode: "flow", url, apiKey: key, flowProxyMeta: S.meta || undefined });
      if (!saved.ok) { fail("The key could not be saved.", saved.error, "Try again"); return; }
    }
    const t = await send({ type: "FP_TEST", baseUrl: target.baseUrl });
    done();
    if (!t.ok) {
      S.failed = 5; render();
      errorBox(err, "The test call did not work.", t.error || "", "fsSaveRetry", "Test again").addEventListener("click", save);
      return;
    }
    S.failed = null; S.done.add(5); steps[4].querySelector(".fs-sum").textContent = "connected"; render();
    $("fsDone").hidden = false;
    $("fsDoneText").textContent = `The IFS instance "${target.name}" (${target.baseUrl}) is now set to Via Flow. The test call came back in ${t.ms} ms (IFS ${t.featureUpdate || "?"} / ${t.serviceUpdate || "?"}), read through Flow.`;
  }
  $("fsSave").addEventListener("click", save);
  $("fsClose").addEventListener("click", () => window.close());

  // ---- start
  loadInstances();
  resetParts();
  open(1);
  loadOrgs();
})();
