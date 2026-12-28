/** Instance select + permission-set checklist, shared by the Quick Report and Custom LU deploy
 *  forms. Instances come from Settings; ticks are pre-set from the per-instance memory and those sets are listed first. */
function renderPermissionPicker(container, { send, onError, emptySetsText, onChange, onInstance, presetBaseUrl }) {
  const select = document.createElement("select");
  const sets = document.createElement("div");
  sets.className = "checklist";
  sets.dataset.searchAlways = "1"; // shared panels/combobox.js adds the search field above the list
  container.append(select, sets);

  let allInstances = [];
  (async () => {
    const response = await send({ type: "LIST_INSTANCES" });
    if (!response.ok) return onError(response.error);
    allInstances = response.instances;
    const instances = response.instances.slice().sort((a, b) => a.name.localeCompare(b.name));
    if (!instances.length) {
      sets.textContent = "No IFS instances yet — add one in Settings.";
      select.hidden = true;
      return;
    }
    select.append(new Option("Choose an IFS instance…", ""));
    for (const instance of instances) select.append(new Option(instance.name, instance.baseUrl));
    if (presetBaseUrl && instances.some((i) => i.baseUrl === presetBaseUrl)) {
      select.value = presetBaseUrl;
      select.onchange();
    }
  })();

  let selectToken = 0; // bumped on every change so a slow response for a previous instance is ignored
  select.onchange = async () => {
    const token = ++selectToken;
    onChange(false);
    if (onInstance) onInstance(select.value); // the caller may load things that do not depend on the permission sets (the user list)
    sets.textContent = "";
    if (!select.value) return;
    sets.textContent = "Loading permission sets…";
    const response = await send({ type: "PERMISSION_SETS", baseUrl: select.value, masterPassword: "" });
    if (token !== selectToken) return;
    sets.textContent = "";
    if (!response.ok) return onError(explainLocked(response));
    const remembered = new Set(response.remembered);
    if (!response.sets.length) sets.textContent = emptySetsText;
    // Already assigned (remembered) permission sets first, the rest keeps IFS's order.
    const ordered = [...response.sets.filter((ps) => remembered.has(ps.id)), ...response.sets.filter((ps) => !remembered.has(ps.id))];
    for (const ps of ordered) {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = ps.id;
      box.checked = remembered.has(ps.id);
      label.append(box, document.createTextNode(` ${ps.name === ps.id ? ps.id : `${ps.id} - ${ps.name}`}`));
      sets.appendChild(label);
    }
    onChange(true);
  };

  // Loading the sets (and the user list of the Permission Check tab) fails while the saved
  // credentials are locked; after unlocking, load again for the instance that is picked.
  document.addEventListener("ifs-unlocked", () => { if (select.value) select.onchange(); });

  return {
    baseUrl: () => select.value,
    modeOf: (baseUrl) => { const i = allInstances.find((x) => x.baseUrl === baseUrl); return (i && i.mode) || "direct"; },
    selectedIds: () => [...sets.querySelectorAll("input:checked")].map((b) => b.value),
    instanceLabel: (baseUrl) => {
      const option = [...select.options].find((o) => o.value === baseUrl);
      return option ? option.text : baseUrl;
    }
  };
}
