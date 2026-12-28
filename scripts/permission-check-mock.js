// Dev check (not part of npm test; needs Playwright): loads sidepanel.html with a mocked chrome API and runs the Permission Check user list
// through its cases: users, no users, error, no answer, module update needed, missing key, locked then unlocked, permission sets failing.
// Run: node scripts/permission-check-mock.js (adjust the playwright path below if needed)
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const scenarios = {
  users: { PC_TARGETS: { ok: true, users: [{ id: "ALICE", name: "Alice A" }, { id: "BOB", name: "BOB" }] } },
  zero: { PC_TARGETS: { ok: true, users: [] } },
  error: { PC_TARGETS: { ok: false, error: "IFS request failed (/PermissionSetHandling.svc/UserSet, 403): not allowed" } },
  noanswer: { PC_TARGETS: "hang" },
  needsupdate: { PC_TARGETS: { ok: false, code: "NEEDS_MODULE_UPDATE", error: "The NbIfsProxy module in Flow is older than this Buddy needs for this function." } },
  nokey: { PC_TARGETS: { ok: false, error: "This instance is set to Via Flow, but its endpoint or access key is missing." } },
  locked: { PC_TARGETS: [{ ok: false, needsMasterPassword: true, code: "MASTER_PASSWORD_REQUIRED", error: "Master password needed" }, { ok: true, users: [{ id: "ALICE", name: "Alice" }] }], UNLOCK: { ok: true } },
  setsfail: { PC_TARGETS: { ok: true, users: [{ id: "ALICE", name: "Alice" }] }, PERMISSION_SETS: { ok: false, error: "sets boom" } }
};
(async () => {
  const browser = await chromium.launch();
  for (const [name, replies] of Object.entries(scenarios)) {
    const page = await browser.newPage();
    await page.addInitScript((replies) => {
      const base = { LIST_INSTANCES: { ok: true, instances: [{ name: "Dürr Dental", baseUrl: "https://duerr.example.com", mode: "flow" }] }, PERMISSION_SETS: { ok: true, sets: [{ id: "PS1", name: "Set 1" }], remembered: [] } };
      const r = { ...base, ...replies };
      const noop = () => {};
      const store = { get: async () => ({}), set: async () => {}, onChanged: { addListener: noop } };
      window.chrome = { runtime: { lastError: null, sendMessage: (m, cb) => { let a = r[m.type]; if (Array.isArray(a)) a = a.length > 1 ? a.shift() : a[0]; if (a === "hang") return; setTimeout(() => cb(a || { ok: true }), 5); }, onMessage: { addListener: noop }, getURL: (p) => p },
        storage: { local: store, session: store, sync: store, onChanged: { addListener: noop } }, tabs: { query: async () => [{ id: 1, url: "https://x/" }], onUpdated: { addListener: noop }, create: noop }, sidePanel: {}, i18n: {} };
    }, replies);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("file:///home/user/nb/sidepanel.html");
    await page.evaluate(() => { for (const el of document.querySelectorAll("section[role=tabpanel]")) el.hidden = el.id !== "panel-permission-check"; document.getElementById("pcResult").hidden = false; });
    await page.evaluate(() => typeof pcInitPicker === "function" && pcInitPicker());
    await page.waitForTimeout(100);
    await page.evaluate(() => { const s = document.querySelector("#pcPicker select"); s.value = "https://duerr.example.com"; s.onchange(); });
    await page.waitForTimeout(400);
    if (name === "locked") { console.log("  before unlock:", JSON.stringify(await page.textContent("#pcUserStatus")), "| unlock form visible:", await page.isVisible("#pcUserUnlock button")); await page.fill("#pcUserUnlock input", "pw"); await page.click("#pcUserUnlock button"); await page.waitForTimeout(500); }
    const status = await page.textContent("#pcUserStatus");
    const retry = await page.isVisible("#pcUserRetry");
    const options = await page.$$eval("#pcUserList option", (o) => o.map((x) => x.value));
    console.log(name.padEnd(12), "| status:", JSON.stringify(status), "| retry:", retry, "| options:", options.join(","), errors.length ? "| JS errors: " + errors.join(" ; ") : "");
    await page.close();
  }
  await browser.close();
})();
