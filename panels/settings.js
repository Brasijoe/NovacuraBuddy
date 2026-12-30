// Settings page: section menu, sidebar tab selection, connector labels, setup guide launcher.
(() => {
  const nav = document.getElementById("setNav");
  const SECTIONS = ["general", "ifs", "flow", "github", "backup"];
  const show = (id, replace) => {
    if (!SECTIONS.includes(id)) id = "general";
    nav.querySelectorAll(".set-nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.set === id));
    document.querySelectorAll(".set-page").forEach((p) => { p.hidden = p.dataset.setPage !== id; });
    if (location.hash.slice(1).split("?")[0] !== id) history[replace ? "replaceState" : "pushState"](null, "", `#${id}`);
  };
  nav.addEventListener("click", (e) => { const b = e.target.closest(".set-nav-btn"); if (b) show(b.dataset.set); });
  const fromHash = () => {
    const [id, q] = location.hash.slice(1).split("?");
    show(id, true);
    const p = new URLSearchParams(q || "");
    if (id === "ifs" && p.get("baseUrl")) { prefillInstanceForm({ baseUrl: p.get("baseUrl"), name: p.get("name") || "" }); history.replaceState(null, "", "#ifs"); }
  };
  window.addEventListener("hashchange", fromHash);
  fromHash();
})();

// Connector labels in the Flow Designer on/off (content/designer.js reads the same setting).
(() => {
  const t = document.getElementById("clToggle2");
  chrome.storage.local.get("clLabelsOn").then(({ clLabelsOn }) => { t.checked = !!clLabelsOn; });
  t.addEventListener("change", () => chrome.storage.local.set({ clLabelsOn: t.checked }));
})();

// Grouped Local Assets on the Flow package page on/off (content/asset-groups.js reads agOff).
(() => {
  const t = document.getElementById("agToggle");
  chrome.storage.local.get("agOff").then(({ agOff }) => { t.checked = !agOff; });
  t.addEventListener("change", () => chrome.storage.local.set({ agOff: !t.checked }));
})();

// Which tabs the side panel's sidebar shows. The list is built from sidepanel.html so it never gets out of date.
(async () => {
  const KEY = "hiddenTabs";
  const list = document.getElementById("tabVisList");
  let hidden = new Set();
  const doc = new DOMParser().parseFromString(await (await fetch("sidepanel.html")).text(), "text/html");
  const save = () => chrome.storage.local.set({ [KEY]: [...hidden] });
  for (const g of doc.querySelectorAll(".tab-group:not(.tab-group-solo)")) {
    const h = document.createElement("div");
    h.className = "tab-vis-group";
    h.textContent = (g.querySelector(".tab-group-title") || {}).textContent || "";
    list.appendChild(h);
    for (const btn of g.querySelectorAll(".tab-item")) {
      const tab = btn.id.replace(/^tab-/, "");
      if (btn.closest(".tab-menu-row[hidden]")) continue; // not released: never offered
      const label = document.createElement("label");
      label.className = "tab-vis-item";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.dataset.tab = tab;
      cb.addEventListener("change", () => { if (cb.checked) hidden.delete(tab); else hidden.add(tab); save(); });
      const name = [...btn.childNodes].find((n) => n.nodeType === 3);
      label.append(cb, document.createTextNode(name ? name.textContent.trim() : tab));
      list.appendChild(label);
    }
  }
  const apply = () => list.querySelectorAll("input").forEach((cb) => { cb.checked = !hidden.has(cb.dataset.tab); });
  const r = await chrome.storage.local.get(KEY);
  hidden = new Set(r[KEY] || []);
  apply();
  chrome.storage.onChanged.addListener((c, area) => { if (area === "local" && c[KEY]) { hidden = new Set(c[KEY].newValue || []); apply(); } });
})();
