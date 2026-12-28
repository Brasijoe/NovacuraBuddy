// Permission Check tab. Step 1: scan the flow open in the Designer for the IFS projections it calls,
// per connector (a connector can run as the calling user or as the generic IAM client user).
let pcScan = null; // { flowName, connectors: [{ id, name, type, projections: [{ projection, via }] }], noConnector }
const PC_NONE = "__none__";

function pcHint(text) {
  const el = document.getElementById("pcHint");
  el.textContent = text || "";
  el.hidden = !text;
}

/** The overview groups: one per connector, plus the rows no connector step leads to. */
function pcGroups() {
  const groups = pcScan.connectors.map((c) => ({ id: c.id, title: c.name, subtitle: c.type || "", rows: c.projections }));
  if (pcScan.noConnector.length) groups.push({ id: PC_NONE, title: "No connector", subtitle: "direct calls and modules no connector step opens", rows: pcScan.noConnector });
  return groups;
}

const pcTicked = () => new Set([...document.querySelectorAll("#pcConnectors input[type=checkbox]:checked")].map((b) => b.value));

/** The distinct projections of the ticked groups. */
function pcSelectedProjections() {
  const ticked = pcTicked();
  const rows = new Map();
  for (const g of pcGroups()) if (ticked.has(g.id)) for (const r of g.rows) {
    if (!rows.has(r.projection)) rows.set(r.projection, { assets: new Set(), access: "read" });
    const row = rows.get(r.projection);
    for (const v of r.via) row.assets.add(v);
    if (r.access === "write") row.access = "write";
  }
  return [...rows].map(([projection, r]) => ({ projection, assets: [...r.assets].sort(), access: r.access })).sort((a, b) => a.projection.localeCompare(b.projection));
}

function pcSummary() {
  const n = pcSelectedProjections().length;
  document.getElementById("pcSummary").textContent = `${pcScan.flowName || "Open flow"}: ${n} projection(s) for the ticked connector(s).`;
}

/** One card per connector: tick box, name, and its projections with what leads to each one.
 *  `result` ({ missing, granted }) from a compare adds a status and the suggested permission sets. */
function pcRender(result) {
  const box = document.getElementById("pcConnectors");
  const ticked = box.childElementCount ? pcTicked() : null;
  box.innerHTML = "";
  const state = result ? new Map(result.rows.map((r) => [r.projection, r])) : null;
  const anyIfs = pcScan.connectors.some((c) => /ifs/i.test(`${c.name} ${c.type || ""}`));
  for (const g of pcGroups()) {
    const card = document.createElement("div");
    card.className = "pc-card";
    const head = document.createElement("label");
    head.className = "pc-card-head";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = g.id;
    input.checked = ticked ? ticked.has(g.id) : g.id === PC_NONE || !anyIfs || /ifs/i.test(`${g.title} ${g.subtitle}`);
    input.onchange = pcSummary;
    const title = document.createElement("strong");
    title.textContent = g.title;
    const sub = document.createElement("span");
    sub.className = "pc-sub";
    sub.textContent = ` ${g.subtitle ? g.subtitle + " · " : ""}${g.rows.length} projection(s)`;
    head.append(input, title, sub);
    card.appendChild(head);
    const ul = document.createElement("ul");
    ul.className = "pc-list";
    for (const r of g.rows) {
      const li = document.createElement("li");
      const st = state && state.get(r.projection);
      if (st) li.className = st.state === "ok" ? "pc-ok" : "pc-missing";
      const name = document.createElement("span");
      name.textContent = `${st ? (st.state === "ok" ? "✓ " : st.state === "low" ? "⚠ " : "✗ ") : ""}${r.projection} (${r.access === "write" ? "write" : "read"})`;
      const via = document.createElement("span");
      via.className = "pc-sub";
      via.textContent = ` ${r.via.join(", ")}`;
      li.append(name, via);
      ul.appendChild(li);
    }
    card.appendChild(ul);
    box.appendChild(card);
  }
  if (!pcScan.connectors.length && !pcScan.noConnector.length) box.textContent = "No IFS projection calls found.";
  pcSummary();
}

document.getElementById("pcScanBtn").addEventListener("click", async () => {
  const btn = document.getElementById("pcScanBtn");
  btn.disabled = true;
  document.getElementById("pcResult").hidden = true;
  pcHint("Reading the flow and everything it uses…");
  const response = await send({ type: "PC_SCAN" });
  btn.disabled = false;
  if (!response.ok) return pcHint(response.error);
  pcHint("");
  pcScan = response;
  pcRender(null);
  document.getElementById("pcResult").hidden = false;
});

// Compare with IFS (read-only): the projections of the ticked connectors against one user's or some
// permission sets' grants.
let pcPicker = null;
const pcUsers = new Map(); // baseUrl -> users, so picking an instance again refills the list

function pcMode() { return document.querySelector("input[name=pcMode]:checked").value; }

function pcModeChanged() {
  const user = pcMode() === "user";
  document.getElementById("pcUser").hidden = !user;
  document.querySelector("#pcPicker .checklist").hidden = user;
}
for (const r of document.querySelectorAll("input[name=pcMode]")) r.addEventListener("change", pcModeChanged);

function pcInitPicker() {
  if (pcPicker) return;
  pcPicker = renderPermissionPicker(document.getElementById("pcPicker"), {
    send, onError: pcHint, emptySetsText: "No customer permission sets found.",
    onChange: async (ready) => {
      if (!ready) pcHint("");
      pcModeChanged();
      const baseUrl = pcPicker.baseUrl();
      const list = document.getElementById("pcUserList");
      list.innerHTML = "";
      if (!ready || !baseUrl) return;
      if (!pcUsers.has(baseUrl)) {
        const response = await send({ type: "PC_TARGETS", baseUrl });
        if (!response.ok) {
          // Say it in the list itself (always visible), never an empty list without a reason.
          const why = response.code === "NEEDS_MODULE_UPDATE" ? "The Flow module for this instance needs an update"
            : response.code === "NOT_VIA_FLOW" ? "Not available through Flow yet"
            : `Could not load the users: ${String(response.error || "unknown error").slice(0, 160)}`;
          const o = new Option(why, "");
          o.disabled = true;
          list.append(o);
          return pcHint(explainLocked(response));
        }
        pcUsers.set(baseUrl, response.users);
      }
      if (pcPicker.baseUrl() !== baseUrl) return; // another instance was picked meanwhile
      for (const u of pcUsers.get(baseUrl)) list.append(new Option(u.name === u.id ? u.id : `${u.id} — ${u.name}`, u.id));
      if (!pcUsers.get(baseUrl).length) {
        const o = new Option("IFS returned no active users (the IFS user behind the connection may not be allowed to read users)", "");
        o.disabled = true;
        list.append(o);
      }
    }
  });
}

const pcCompare = createPcCompare({ out: document.getElementById("pcCompareOut"), send, hint: pcHint, onResult: pcRender });

async function pcRunCompare(fromClick) {
  const baseUrl = pcPicker.baseUrl();
  if (!baseUrl) return pcHint("Choose an IFS installation first.");
  const required = pcSelectedProjections();
  if (!required.length) return pcHint("No projections selected.");
  const user = document.getElementById("pcUser").value.trim();
  const roles = pcPicker.selectedIds();
  if (pcMode() === "user" ? !user : !roles.length) return pcHint(pcMode() === "user" ? "Enter an IFS user." : "Tick at least one permission set.");
  return pcCompare.run({ baseUrl, required, fromClick, ...(pcMode() === "user" ? { user } : { roles }) });
}

document.getElementById("pcCompareBtn").addEventListener("click", () => pcRunCompare(true));

pcInitPicker();
