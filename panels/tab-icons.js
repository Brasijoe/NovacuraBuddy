/* One line icon per tab (24x24, stroke = currentColor). Shown in the slim bar at the top of the side panel (tab name + icon)
   and in front of the tab in the menus. Add an entry here when a tab is added. */
(function () {
  const I = {
    tracker: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
    recorder: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5" fill="currentColor"/>',
    "quick-reports": '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4M9 12h7M9 16h7M9 8h3"/>',
    "custom-lus": '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
    "flow-deps": '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="12" r="2.5"/><circle cx="6" cy="18" r="2.5"/><path d="M8.3 7.2l7.4 3.6M8.3 16.8l7.4-3.6"/>',
    "flow-docs": '<path d="M5 4h10a3 3 0 013 3v13H8a3 3 0 01-3-3z"/><path d="M5 17a3 3 0 013-3h10M9 8h5"/>',
    "api-modules": '<path d="M8 4c-2 0-3 1-3 3v2c0 1.5-.8 3-2 3 1.200 0 2 1.500 2 3v2c0 2 1 3 3 3M16 4c2 0 3 1 3 3v2c0 1.500.8 3 2 3-1.200 0-2 1.500-2 3v2c0 2-1 3-3 3"/>',
    flows: '<path d="M7 4v13M3.500 7.500L7 4l3.500 3.500M17 20V7M13.500 16.500L17 20l3.500-3.500"/>',
    "classic-migration": '<rect x="3" y="7" width="7" height="10" rx="1.500"/><rect x="14" y="7" width="7" height="10" rx="1.500"/><path d="M10.500 12h3M12 10.500l1.500 1.500-1.500 1.500"/>',
    "step-recorder": '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10.500l5-3v9l-5-3"/>',
    "module-compare": '<rect x="3" y="4" width="8" height="16" rx="1.500"/><rect x="13" y="4" width="8" height="16" rx="1.500"/><path d="M5.500 9h3M15.500 9h3M5.500 13h3M15.500 15h3"/>',
    "commit-chain": '<circle cx="12" cy="5" r="2.500"/><circle cx="12" cy="19" r="2.500"/><path d="M12 7.500v9"/><circle cx="12" cy="12" r="2.500" fill="currentColor"/>',
    "flow-analysis": '<circle cx="10.500" cy="10.500" r="6.500"/><path d="M15.500 15.500L21 21M7.500 12.500l2-2.500 1.500 1.500 2.500-3"/>',
    "permission-check": '<path d="M12 3l7 3v5c0 5-3 8.500-7 10-4-1.500-7-5-7-10V6z"/><path d="M8.500 12l2.500 2.500 4.500-5"/>',
    "entity-check": '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.700 3 3 7 3s7-1.300 7-3V6M5 12v6c0 1.700 3 3 7 3s7-1.300 7-3v-6"/>',
    "event-triggers": '<path d="M13 2L4.500 13.500H11L10 22l8.500-11.500H12z"/>',
    "step-pin": '<path d="M9 3h6l-1 6 3 3H7l3-3z"/><path d="M12 12v9"/>',
    "permission-sets": '<circle cx="8" cy="12" r="4"/><path d="M12 12h9M18 12v3M15.500 12v2.500"/>',
    "basic-data": '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>'
  };
  const svg = (name) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[name] || '<circle cx="12" cy="12" r="8"/>'}</svg>`;
  window.tabIconSvg = svg;
  window.TAB_ICON_NAMES = Object.keys(I);
})();
