# Flow Analysis: architecture and design notes

The Flow Analysis tab is a port of the standalone "Novacura Flow Analysis" extension (v2.12.0).

Related docs in this folder:
- [hub-api-reference.md](hub-api-reference.md): every Flow Connect Hub call we know of, each marked ✅ confirmed live or 📄 seen only in FlowScript.
- [flow-definition-format.md](flow-definition-format.md): the designer JSON and module FlowScript format, and the rules the analysis applies to it.

## Files

| File | What it does |
|---|---|
| `panels/flow-analysis.js` | The tab: Analyse, Search, Versions, Export. Follows the flow and organisation open in the Designer tab (`FLOW_CONTEXT`). Steps in the results open in the Designer (`FA_GOTO_STEP` in `background.js`). |
| `lib/flow-analysis/hub.js` | Hub calls, one function per call, all read-only. |
| `lib/flow-analysis/tree.js` | Loads an application, automation, portal page or component with every asset it uses (consists-of), each asset fetched once. |
| `lib/flow-analysis/analysis.js` | The analysis (no API calls): errors and warnings per step, phrases and translations, IFS projections, PL/SQL APIs and views, the APPs10 table. |
| `lib/flow-analysis/render.js` | Lays out the results for the narrow panel. Views: overview, `#ifs`, `#issues`, `#d=<asset>`. |
| `lib/flow-analysis/export.js` | .csv and .xlsx export with no libraries. |
| `lib/flow-analysis/search.js` | Text search over every asset below the scope: names, step labels, step configuration, phrases, module source. |
| `lib/flow-analysis/flow-variables.js` | On the Hub's Variables page: every flow variable with the applications, assets (components, modules) and steps that use it (`environment.<Name>`). |
| `lib/flow-analysis/diff.js` | Compares two versions of a definition by replaying the designer events. Layout-only changes are ignored. |
| `lib/flow-analysis/flow-export.js` | Zip of a flow with everything it uses: `<App>/<App>.json`, `<App>/<Component>/<Component>.json`, `<App>/<Module>/<Module>.flowscript`. |
| `lib/flow-analysis/*.test.js` | Unit tests (`npm test`). |

## Sign-in

Every Hub call goes through the background page (`FA_HUB` in `background.js`), which holds the Flow session token Buddy captures from build.novacura.com. It lets through only read calls: any GET plus two read-only POST lookups (`versions/batch` and `deploymentoverview`). The portal page read goes to `https://api.novacura.com/board/…` with the same token (GET only). A 401 there is treated as "no access", so it never drops the Flow sign-in. Otherwise a 401 means the sign-in expired: reload the Flow tab and try again.

## Hub calls used

All paths are under `/admin` (the background page adds it).
- Security: `whoAmI`, environments and users of the organisation, one user.
- Packages: list, package assets, products, product consists-of, asset consists-of, deployment overview.
- Flow variables: the ones the Variables page lists (the values are dropped at once), App Library assets.
- Portal pages (board service, not under `/admin`): a page's content in the Development environment.
- Items: designer JSON, committed version, module FlowScript (`designerXml/{version}`).
- Versions: `versions/batch`, version history of an item.

See `lib/flow-analysis/hub.js` for the exact paths and [hub-api-reference.md](hub-api-reference.md) for what each returns.

## Design history

Decisions made while building the standalone extension, newest last:
- **No whole-organisation analysis.** An organisation shows its hierarchy only. Clicking a package or application analyses that one.
- **"Ignore _SYS packages" is on by default.** Calls to `*_SYS` packages are dropped from the API lists and the APPs10 table.
- **APPs10 or IFS Cloud.** The APPs10 card is hidden when there are no APPs10 rows. Flows that use IFS Cloud projections get an IFS Cloud card instead. The .xlsx has an Overview sheet (every API function, view and table once) plus one sheet per application. "Run as -" means a script step.
- **Compare ignores layout.** Locations and annotations are not changes. Only changed assets are listed, each with its own diff.
- **Dev is excluded from deployed versions,** as the Hub does. Deployed and older versions are on one "Compare versions" page, separate from Search.
- **Search lists shared assets once,** with every place they are used.
- **Data-source steps** are machine, script, assignment and table steps, and side chains are allowed (no "unconnected step" warning for them).
- **Unsaved steps are not warned.** Uncommitted, unconnected steps are skipped.
- **Step links** use `?item={stepId}&docPath={sub flow ids joined by '.'}`. The `docPath` meaning is an assumption, not yet checked on the live Hub.

- **The flow variables check reads as little as possible** (2026-12-22). It starts on a click, lists nothing before that, and covers every variable of the open Variables page. Names that flows read but the page does not list are left out. The package and library lists give every asset once with its version, so there are no consists-of calls. What was found (not the flow, not the variable values) is kept in `chrome.storage.local` (`faFlowVariables:<org>`) per asset version (`headVersionId` + `lastSavedDate`), so the next check only reads changed assets. "Read all again" ignores what was kept. That a save always changes one of those two fields is an assumption, not yet checked on the live Hub.
- **Flow variables count direct uses.** An application counts for a variable only when its own steps read it. What uses an asset that reads it is under that asset's "Used in" node (closed), the hierarchy upwards: components, then applications. A name opens that flow's analysis, with a link back to the result.
- **Unused assets in the flow variables result** follow the hierarchy's rules (`markUnused`), also for steps in sub flows and along the whole chain: what only an unused component uses is unused too.
- **Portal pages and automations in the hierarchy** (2026-12-22). Neither has a designer item. A portal page shows the components of its portlets (consists-of) and, as names only, the applications its buttons open. An automation shows the component it runs. Both can be analysed from the organisation page.
- **What a page's buttons open costs one call per portal page** of the analysed package (plus one for the environments), only for an analysis, not for search or the projection scan. A page that cannot be read says so in the hierarchy.
- **One IFS Cloud card** (2026-12-22): "By projection" (version, flows, functions with their steps) and "By flow" (kind and number of uses, with the type filters). The exports are on the card. Each flow has the "Open ↗" link of the search and the errors list, in both tabs (2026-12-24).
- **Cards fold at their title** and start open. A folded card stays folded when the analysis is shown again in the same panel.
- **Modules are told apart by id and version, not by name** (2026-12-24). An application or component is linked to a committed version of each module it uses, which can be older than the newest. The analysis and the organisation's projection scan read that version's source and show its number ("v7") and the IFS version in it. Modules that share a name also show where they are from (library or package). With two modules of one name in the same flow, a call belongs to the one that declares the function.
- **The IFS Cloud card lists a projection once per module and IFS version.** The number of projections still counts names. The exports have the columns IFS version, Module and Module version.
- **Modules that are not found** (2026-12-24) are in the IFS Cloud card (first in "By projection") and the exports, never in the hierarchy (Navoda, 2026-12-24). A module is not found when it is neither in the package nor in the library, by id. "The package" is the one of the application above it, so a module that only exists in the package of a shared component is not found (the card names that package). Being in consists-of proves nothing: it also names modules of other packages (HAR 2026-12-24: an application used 9 assets that were in neither list). Names that steps use without the module being added count too: `open Name` in a script, except Flow's own modules (`FLOW_MODULES` in tree.js), and names ending in "Handling". When the Hub still gives the source, the module stays with its projection, marked; else it is listed by name, IFS or not. When a list cannot be read, the card lists the flows that could not be checked.
- **Module versions cost** one read per version in use and one `versions/batch` call per 100. The search still reads the current versions. Components are analysed in their current version, also when an application is linked to an older one.
- **"Not used here"** in the hierarchy: the flow's own steps do not use the asset, but a portal page or automation does.

- **"Not used" is only said when every asset could be read.** Portal pages, phrasebook assets and connector settings are not checked.

## Rules for this code

- Never guess an endpoint. If a call is not in the API reference, get the URL and a sample response first.
- Each API call is its own function, with no duplicated code.
- When you add or confirm a call, update [hub-api-reference.md](hub-api-reference.md) in the same change, marking it ✅ or 📄.
- When an analysis shows something new about the format, update [flow-definition-format.md](flow-definition-format.md). Keep results of single flows out of it.
