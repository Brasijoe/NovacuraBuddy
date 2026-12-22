// The compare/apply part of the Permission Check, shared by the Permission Check tab and the LU
// editor: compares required projections with the grants of one IFS user or some permission sets,
// shows the mapping to permission sets, and applies the confirmed changes (two clicks).
// createPcCompare({ out, send, hint, onResult }) -> { run({ baseUrl, required, user, roles, fromClick }) }
function createPcCompare({ out, send, hint, onResult }) {
  let last = null; // the parameters of the latest run, so a refresh after Apply asks the same question

  /** Reads the grants and redraws. `fromClick`: the permission request needs the user gesture of a
   *  click; a refresh after Apply has none, so it only checks the permission is still there. */
  async function run({ baseUrl, required, user, roles, fromClick }) {
    if (!baseUrl) return hint("Choose an IFS installation first.");
    if (!required.length) return hint("No projections selected.");
    last = { baseUrl, required, user, roles };
    const origin = new URL(baseUrl).origin;
    const granted = await new Promise((resolve) => fromClick
      ? chrome.permissions.request({ origins: [origin + "/*"] }, resolve) // before any other await
      : chrome.permissions.contains({ origins: [origin + "/*"] }, resolve));
    if (!granted) return hint(`Permission for ${origin} was not granted.`);
    hint("Reading grants from IFS…");
    const response = await send({ type: "PC_COMPARE", baseUrl, required, ...(user ? { user } : { roles }) });
    if (!response.ok) return hint(explainLocked(response));
    hint("");
    if (onResult) onResult(response);
    pcShowMapping(response);
    return response;
  }

  // Mapping: per projection a dropdown of the permission sets it may sit in. The ones that grant it
  // now are pre-selected; ticking more adds a grant, unticking removes one. Only a preview for now.
  let pcMap = null; // { rows, assignable, selected: Map(projection -> Set(role)) }

  function pcDropdown(row, assignable, onChange, store = "selected", label = "permission set(s)") {
    const details = document.createElement("details");
    details.className = "pc-dd";
    const summary = document.createElement("summary");
    details.appendChild(summary);
    const list = document.createElement("div");
    list.className = "pc-dd-list";
    const chosen = () => pcMap[store].get(row.projection);
    const refresh = () => { summary.textContent = chosen().size ? `${chosen().size} ${label}` : "none selected"; };
    for (const p of assignable) {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = chosen().has(p.id);
      box.onchange = () => {
        const set = chosen();
        if (box.checked) set.add(p.id); else set.delete(p.id);
        refresh();
        onChange();
      };
      label.append(box, document.createTextNode(` ${p.name === p.id ? p.id : `${p.id} - ${p.name}`}`));
      list.appendChild(label);
    }
    if (!assignable.length) list.textContent = "No permission sets available.";
    details.appendChild(list);
    refresh();
    return details;
  }

  function pcShowMapping(response) {
    pcMap = { rows: response.rows, assignable: response.assignable, user: response.user, selected: new Map(response.rows.map((r) => [r.projection, new Set(r.current)])), give: new Map(response.rows.map((r) => [r.projection, new Set()])), sysGive: new Map(response.rows.map((r) => [r.projection, new Set()])) };
    if (response.warning) hint(response.warning);
    out.hidden = false;
    out.innerHTML = "";
    const systemRows = response.rows.filter((r) => r.system);
    const projRows = response.rows.filter((r) => !r.system);
    const open = projRows.filter((r) => r.state === "missing" || r.state === "low");
    const notFound = projRows.filter((r) => r.state === "notfound");
    const done = projRows.filter((r) => r.state === "ok");
    const countable = projRows.length - notFound.length;
    const head = document.createElement("p");
    head.className = "list-count";
    head.textContent = open.length
      ? `${open.length} of ${countable} projection(s) need a grant or a higher access level.`
      : `All ${countable} existing projection(s) are granted.`;
    out.appendChild(head);
    const preview = document.createElement("div");
    preview.className = "pc-preview";
    const section = (title, hint, rows) => {
      if (!rows.length) return;
      const h = document.createElement("h4");
      h.textContent = `${title} (${rows.length})`;
      h.title = hint;
      out.appendChild(h);
      const grid = document.createElement("div");
      grid.className = "pc-grid";
      for (const row of rows) {
        const name = document.createElement("div");
        name.className = "pc-proj" + (row.state === "ok" ? "" : " pc-missing");
        name.textContent = row.projection;
        const note = document.createElement("div");
        note.className = "pc-sub";
        note.textContent = `needs ${row.access === "write" ? "write (Full)" : "read (ReadOnly)"}` +
          (row.state === "low" ? " · granted read-only now" : "") + (row.state === "notfound" ? (row.createdByDeploy ? " · created by this deploy, nothing to grant yet" : " · not found in IFS, cannot be granted") : "") + (row.state === "ok" && row.via ? ` · via ${row.via}` : "");
        name.appendChild(note);
        if (row.state === "notfound") { name.classList.add("pc-missing"); grid.append(name, document.createElement("div")); continue; }
        if (row.managed.length) {
          const m = document.createElement("div");
          m.className = "pc-sub";
          m.textContent = `Also granted by IFS-delivered: ${row.managed.join(", ")}`;
          name.appendChild(m);
        }
        const cell = document.createElement("div");
        cell.appendChild(pcDropdown(row, response.assignable, pcRenderPreview.bind(null, preview)));
        if (row.others.length) {
          const o = document.createElement("div");
          o.className = "pc-sub";
          o.textContent = `Other permission sets with this projection: ${row.others.join(", ")}`;
          name.appendChild(o);
          if (response.user) { // sets the user does not have yet can be given to the user
            const give = pcDropdown(row, row.others.map((id) => ({ id, name: id })), pcRenderPreview.bind(null, preview), "give", "to give to user");
            give.classList.add("pc-dd-give");
            give.querySelector("summary").title = "Give the user these permission sets";
            cell.appendChild(give);
          }
        }
        grid.append(name, cell);
      }
      out.appendChild(grid);
    };
    if (systemRows.length) {
      const h = document.createElement("h4");
      h.textContent = `System privileges (${systemRows.length})`;
      h.title = "Granted on a permission set's System Privileges tab; pick the permission set to grant it to";
      out.appendChild(h);
      for (const r of systemRows) {
        const ok = r.state === "system-granted";
        const p = document.createElement("div");
        p.className = "pc-proj" + (ok ? "" : r.state === "system-missing" ? " pc-missing" : "");
        p.textContent = `${ok ? "✓ " : r.state === "system-missing" ? "✗ " : "? "}${r.projection}`;
        const note = document.createElement("div");
        note.className = "pc-sub";
        note.textContent = ok ? `needed for: ${r.via.join(", ")}` : r.state === "system-missing"
          ? `missing for this user. Pick a permission set below to grant it to. Needed for: ${r.via.join(", ")}${r.detail ? ` · ${r.detail}` : ""}`
          : `could not be checked (${r.detail || "unknown"}). Needed for: ${r.via.join(", ")}`;
        p.appendChild(note);
        out.appendChild(p);
        if (r.state === "system-missing" && response.assignable.length) {
          const dd = pcDropdown(r, response.assignable, pcRenderPreview.bind(null, preview), "sysGive", "permission set(s) to grant it to");
          dd.classList.add("pc-dd-give");
          out.appendChild(dd);
        }
      }
    }
    section("Not granted", "Missing, or granted read-only while the flow writes", open);
    section("Not found in IFS", "These projections do not exist on the selected instance (typo, other IFS version, removed, or created by the deploy itself), so nothing can be granted", notFound);
    section("Already granted", "Pre-selected are the permission sets that grant the projection now; untick to remove a grant", done);
    const ph = document.createElement("h4");
    ph.textContent = "Planned changes";
    out.append(ph, preview);
    pcRenderPreview(preview);
  }

  /** What the ticks would change, as the exact list that Apply sends: grants, removals (listed
   *  separately) and permission sets given to the user. Not-found projections never appear. */
  let pcPlan = [];
  let pcConfirming = false;

  function pcBuildPlan() {
    const plan = [];
    for (const row of pcMap.rows) {
      if (row.system) {
        for (const role of pcMap.sysGive.get(row.projection) || []) plan.push({ type: "grantsys", privilege: row.projection, role });
        continue;
      }
      if (row.state === "notfound") continue;
      const now = new Set(row.current), want = pcMap.selected.get(row.projection);
      for (const role of want) if (!now.has(role)) plan.push({ type: "grant", projection: row.projection, role, access: row.access });
      for (const role of now) if (!want.has(role)) plan.push({ type: "revoke", projection: row.projection, role });
    }
    const given = new Set();
    for (const roles of pcMap.give.values()) for (const role of roles) given.add(role);
    for (const role of given) plan.push({ type: "assign", user: pcMap.user, role });
    return plan;
  }

  function pcRenderPreview(box, results) {
    pcConfirming = false;
    box.innerHTML = "";
    pcPlan = pcBuildPlan();
    const label = (c) => c.type === "grant" ? `Grant ${c.projection} to ${c.role}`
      : c.type === "revoke" ? `Remove ${c.projection} from ${c.role}` : c.type === "grantsys" ? `Grant system privilege ${c.privilege} to permission set ${c.role}` : `Give permission set ${c.role} to user ${c.user}`;
    const groups = [["Grants", pcPlan.filter((c) => c.type === "grant")], ["Removals", pcPlan.filter((c) => c.type === "revoke")], ["System privileges", pcPlan.filter((c) => c.type === "grantsys")], ["Permission sets for the user", pcPlan.filter((c) => c.type === "assign")]];
    const resultOf = new Map((results || []).map((r) => [r.change, r]));
    for (const [title, list] of groups) {
      if (!list.length) continue;
      const h = document.createElement("div");
      h.className = "pc-sub";
      h.textContent = title;
      const ul = document.createElement("ul");
      ul.className = "pc-list";
      for (const c of list) {
        const li = document.createElement("li");
        const r = resultOf.get(c);
        li.textContent = `${r ? (r.ok ? "✓ " : "✗ ") : ""}${label(c)}${c.type === "grant" && c.access !== "write" ? " (needs read only; IFS grants Full for now)" : ""}${r && !r.ok ? ` — ${r.error}` : ""}`;
        if (title === "Removals") li.className = "pc-missing";
        ul.appendChild(li);
      }
      box.append(h, ul);
    }
    if (!pcPlan.length) box.appendChild(document.createTextNode("No changes selected."));
    else {
      const btn = document.createElement("button");
      btn.className = "btn-primary";
      btn.textContent = `Apply ${pcPlan.length} change(s) in IFS`;
      btn.onclick = () => pcApply(btn, box);
      box.appendChild(btn);
    }
  }

  /** Re-reads the grants after a write. IFS can take a moment to show a fresh grant, so it looks
   *  again (up to 3 times) until every applied grant and removal shows. */
  async function pcRefreshAfterApply(changes) {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 1500));
      const response = await run({ ...last, fromClick: false });
      if (!response || !response.rows) return;
      const rowOf = new Map(response.rows.map((r) => [r.projection, r]));
      const settled = changes.every((c) => c.type === "assign" || c.type === "grantsys" || !rowOf.get(c.projection)
        || (c.type === "grant" ? rowOf.get(c.projection).current.includes(c.role) : !rowOf.get(c.projection).current.includes(c.role)));
      if (settled) return hint(`Applied ${changes.length} change(s); the check below shows the new state.`);
    }
    hint(`Applied ${changes.length} change(s), but IFS does not show them all yet. Press "Check permissions" again in a moment.`);
  }

  /** Two clicks: the first shows what will be written, the second writes it. */
  async function pcApply(btn, box) {
    if (!pcConfirming) {
      pcConfirming = true;
      const removals = pcPlan.filter((c) => c.type === "revoke").length;
      btn.textContent = `Click again to write ${pcPlan.length} change(s) to IFS${removals ? ` (${removals} removal(s))` : ""}`;
      return;
    }
    const baseUrl = last.baseUrl;
    btn.disabled = true;
    btn.textContent = "Writing to IFS…";
    const changes = pcPlan.map(({ access, ...c }) => c);
    const response = await send({ type: "PC_APPLY", baseUrl, changes });
    if (!response.ok) { pcRenderPreview(box); return hint(explainLocked(response)); }
    const byChange = response.results.map((r, i) => ({ ...r, change: pcPlan[i] }));
    const failed = byChange.find((r) => !r.ok);
    pcRenderPreview(box, byChange);
    hint(failed ? `Stopped at the first error: ${failed.error}` : `Applied ${byChange.length} change(s). Reloading the check…`);
    if (!failed) pcRefreshAfterApply(byChange.map((r) => r.change));
  }


  return { run };
}
