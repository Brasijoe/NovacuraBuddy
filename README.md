# Novacura Buddy

A Chrome side-panel extension (Manifest V3) for people who build Novacura Flow apps on top of IFS Cloud.
It watches the IFS projection calls your browser makes, turns them into Flow Connect modules, and adds
tools for deploying IFS objects and moving flows between packages and environments.

📘 **User guide:** [docs/guide/Novacura-Buddy-Guide.pdf](docs/guide/Novacura-Buddy-Guide.pdf)

## Features

The side panel groups its tabs into three menus. Hover the ⓘ icons in the panel for a short explanation of each tab and section.

**IFS Functions**
- **Projection Tracker** (main tab) – lists the IFS projections your IFS pages call on the selected instance. Switch one on to create its Flow module and add it to the flow open in the Designer tab. You can also search projections you haven't opened yet. A ⟳ button on every switched-on module refreshes it: regenerates the module from the projection as it is on IFS now, commits a new module version and updates the open flow.
- **Traffic Recorder** – records IFS projection calls with requests and responses. Filter them in the viewer, drop redundant ones and create a Flow asset from the rest.
- **Quick Reports** – SQL Quick Reports kept in your GitHub repo. Group them in expandable customer folders (create folders, drag & drop reports; the editor has a sidebar to jump between reports). Deploy one to an IFS instance with permission sets, then create its Flow module. "Scan org for Quick Report usage" lists which flows of a Flow organisation call which Quick Report (id, name, linked flows); click a row to see its SQL and details from IFS, and Edit to update it in IFS. The scan can cover the whole organisation or just the flow open in the Designer; each result row links to the Quick Report in IFS.
- **Custom LUs** – design Custom Logical Units with attributes and deploy them to an IFS instance, or add attributes to existing LUs. The deploy form has a **Check required permissions** button: it finds the IAM client user the extension signs in as and compares it with the projections the LU generator calls (EntityConfigHandling, PermissionSetHandling, ProjectionExplorer, the LU's own projection), with the same grant preview and apply as Permission Check.
- **Flow Dependencies** – pick an IFS installation and scan it for everything that calls Novacura Flow (run.novacura.com / app.novacura.com, and/or your own addresses or parts of them): events, event actions, active workflows, routing rules, routing addresses and page commands. The results open in a new tab, grouped per Flow package and then per automation; chains that call the same automation sit side by side and run top to bottom (event and event action, workflow, routing rule and routing address, then the automation), with event actions that are not enabled or published and disabled routing rules marked, grouped per endpoint or, for run.novacura.com / app.novacura.com, per Flow package of the called automation or app (switch on the results page). Read-only. An "Export for LLM" button downloads all results as one Markdown file (chains per package and automation, plus JSON) to hand to an LLM with your own instructions.
- **Entity Check** (WIP) – scans the open flow, a package or a whole organisation for the IFS projections (entities) in use and shows whether each is enabled (Active) in a chosen IFS instance, with realtime search and filters. Each projection has a switch to enable or disable it in IFS (confirmed per click, read back); enabling also grants it to the permission sets you tick. Uses the Projection Explorer ActivateDES/DeactivateDES actions; not yet tested live.
- **Permission Check** – scans the flow open in the Designer for every IFS projection it calls, per connector (pick the connectors to check, since they can run as the user or the IAM client user), and compares them with the grants of an IFS user or of permission sets: shows what is missing and which permission sets already grant it. Shows a preview of the grants to add or remove per projection (permission set dropdowns), then applies them to IFS after a second confirming click (grants, removals, and giving permission sets to the user). Revoke and user-grant calls are not yet confirmed live, and Read Only grants are not supported.
- **Event Triggers** (WIP) – trigger a Flow automation from an IFS event. Pick an automation with an active webhook (Dev, Test or Prod endpoint), an IFS installation, an event and the queue (default NOTIFICATIONS), paste the access key and preview: the tab then creates the XSLT transformer `C_XML_TO_JSON_FLAT` (once per IFS instance; flattens the IFS XML into one-level JSON), the routing address (REST sender using that transformer and calling the webhook with the access key as x-api-key), the routing rule (application message, the event as message function, same queue) and the event action in IFS, then maps the automation's single input variables to columns of the event (suggested by name; old or new value; the column is activated when it is off, existing parameters are never changed). Existing objects are reused, names are `Nc` + the automation name in CamelCase, nothing is deleted.

**Flow Functions**
- **API Modules** – turns an OpenAPI 3.x or Swagger 2.0 description into a Flowscript module (list GETs become Queryables) and adds it to the open flow. Your own code inside `// @custom-add` / `// @custom-replace` blocks survives generating the module again, see [docs/api-module-custom-code.md](docs/api-module-custom-code.md).
- **Import/Export** – export flows and whole packages with the modules and sub-flows they use, import such a file, or copy them straight to another organisation or package.
- **Flow Classic Migration** – load a Flow Classic export (.wap / .flow), map its connectors, and create the flows in Flow Connect: every step is translated to Connect steps and FlowScript, included flows are created first and IFS OData steps get their module generated from an IFS instance. Flows are saved, not committed. Based on the Quick Report Deployer's Migration Helper.
- **Module Compare** – after an IFS upgrade, generate every IFS module of an organisation (or one package plus the App Library) fresh from the upgraded instance, diff it against the module in Flow, and see which functions and types your flows use are hit (sub-functions included), each change rated Critical/Major/Minor/Info, down to the flow steps that use them. Affected steps are also marked in the Flow Designer (badge per step plus a list). Update changed modules from the results.
- **Connector labels** – in the Flow Designer a small colour-coded label above every step shows which connector it uses (steps without a connector get none). Read-only; off by default; switch it on with the "Connector labels" checkbox at the top of the side panel.
- **Grouped Local Assets** – on a Flow package page the expanded Local Assets grid is regrouped into foldable sections (Endpoints, Fragments, Modules, Not used) or shown as a hierarchy (apps, pages and automations on top, what they use below). Display only, nothing is saved to Flow; a switch above the grid goes back to Flow's own list, and Settings turns it off.
- **PL/SQL test script** – while a Database step is open in the Flow Designer, a button creates a PL/SQL Developer test script (.tst) from the step's code with the test values entered there already filled in. The Flow binds (`:= :MyVar`) stay unchanged. A second button copies the code with the test values written in as PL/SQL literals (`'text'`, `12`, `NULL`, `TO_DATE(...)`). Read-only: nothing is written to the flow.
- **PL/SQL copy with values (web client)** – in the Flow web client (app.novacura.com), the Diagnostic panel's Trace Logs get one button, *Add PL/SQL & REST info*. Nothing runs before it is pressed. Then the logged Database steps are looked up in the flow's designer data, only in the org, package and app version the client runs (the committed version, or on Development the latest saved one, plus the assets it calls, read at once) and their log rows get a *Copy with values* button: the step's SQL with the Variables tab's current values written in as PL/SQL literals. Logged HTTP calls (REST steps and Flowscript REST calls alike) get *Copy Postman*: a Postman collection (v2.1, Import > Raw text) built from the call's own details in the log (method, URL, headers, body); the masked token becomes a Postman variable. *Download trace* saves every Trace Logs row (all types, with the expanded details of logged calls) and the current variables as one JSON file for analysis or an AI. A Designer tab must have been open once for the Flow login.
- **Pin Step** – keeps a read-only copy of the step window open in the Flow Designer (its code editors and fields) in the side panel, so you can read and copy it while editing another step. A *Pin Step* button in the step window (next to the PL/SQL buttons, or alone at the same place) pins the open step and opens the Pin Step tab; pins are kept per flow and stay when you switch tabs. Once you pinned a step in this browser session, an *Open pinned step* button sits at the bottom right of the Designer whenever the Pin Step tab is not in view. Pin up to six steps per flow, reopen a pinned step in the Designer (applies the open one first, experimental), fold or update them, change the text size, switch pinning off with the checkbox at the top. Nothing is written to the flow.
- **Commit Dependencies** (not fully tested, try it on a copy first) – scan where the open module or flow is used and show the flows above it as a tree. Untick what should stay, then commit (default) or only save, bottom to top: each flow is pointed at the new versions below it and saved with all its steps. Stops at the first error, Undo per step and an optional deploy afterwards.
- **Flow Analysis** (read-only) – ported from the standalone Novacura Flow Analysis extension v2.12.0. Analyse the open flow, a package or a whole organisation: errors and warnings per step (click a step to show it in the Designer), phrases and translations, IFS projections, PL/SQL APIs, views and the APPs10 table (Excel/CSV export). Text search across every flow, component, page and module. Compare versions: deployed version per environment, any older version or unsaved changes, down to the changed steps and fields in each asset. Export a flow with everything it uses as a zip.
- **Step Recorder** – records what you do in the Flow web client (app.novacura.com): one numbered step per click, finished input or selection with a ready sentence, and one screenshot per page (same screen and mostly the same visible controls) showing a numbered marker for every step on it in German, English or French. An option also records clicks on read-only objects ("Note ..."). Pause/resume, sub-workflow numbering (4.1, 4.2 …), edit, move, merge and delete steps; password fields are never captured. Control types other than buttons and plain inputs are guessed from the page layout (⚠) until inspected on the real client. Stop opens a full-screen editor (header fields, inline edits, free text sections, crop, blur, movable marker, autosave) and **Export PDF** prints a Novacura-design document (cover, contents, steps) via the print dialog's Save as PDF; **Export Word** downloads the same as an editable .docx. Saved recordings reopen from the tab. UI translation comes later. Needs access to app.novacura.com (new host permission).
- **Compare Permission Sets** (WIP, untested) – compares the projection and action grants of permission sets between two IFS instances (A and B). Tick any number of sets, see what differs, then create sets missing on the other instance, merge both ways, or pick a reference (template) instance and copy or sync to the other one. A preview lists every change; writing needs a second click. Creating sets and removing grants are not yet confirmed live; action grants are compared only.
- **Documentation** – document the flow open in the Designer tab for people and LLMs: steps with a Mermaid diagram, every asset it uses (recursively, with module source), which flows use it and, optionally, which IFS events and workflows call it. The LLM file opens with a task: write an eight-chapter flow documentation (name, type, business purpose, systems, trigger, process with BPM and SIPOC, participants, dependencies), so you only tell the LLM to follow the file. It also has custom IFS objects, contributors, a dependency map to visualise and (optionally) the Novacura design system.  Two selectors (Low / Standard / High) set the documentation detail level and the BPM model level; at High the BPM maps dependencies in depth (sub-flow steps, module functions, and with an IFS installation the entities and fields of each projection). Download the file and attach it to an LLM chat.

**Settings** – your IFS instances, credentials and the GitHub repository used for Quick Reports and Custom LUs.

## Install

1. Download `NovacuraBuddy-vX.Y.Z.zip` from the latest [GitHub Release](https://github.com/Brasijoe/NovacuraBuddy/releases/latest) and unzip it into a folder you keep (for example `C:\dev\NovacuraBuddy`). Alternatively clone this repository.
2. Open `chrome://extensions`, turn on **Developer mode** and click **Load unpacked**.
3. Select the folder that contains `manifest.json`.
4. Pin the extension and click its icon to open the side panel, then add your IFS instances under **Settings**.

## Updating

When a newer release exists, the side panel shows an update banner. Download the zip it links to, unzip it
over the **same folder** (replace the files, don't pick a new folder) and click reload on
`chrome://extensions`. Your saved instances and settings are kept: Chrome stores them in its own profile, not in the
extension folder. If you installed from a git clone, `git pull` and reload instead.

The settings are lost only if you remove the extension or load it from a different folder (an unpacked
extension's ID comes from its folder path). Before doing either, use **Settings → Backup & restore → Export
settings** and restore the file afterwards. Secrets in the file stay encrypted with your master password.

The master password can't be recovered. If you forgot it, use **Forgot password?** next to the Unlock field: it clears
the password check, the saved IFS client secrets and the GitHub token (the installation list stays), and you set a new
password by entering the secrets again.

## Releases

Bumping `version` in `manifest.json` on `master` publishes a release automatically: the
[Release workflow](.github/workflows/release.yml) runs the tests, builds `NovacuraBuddy-vX.Y.Z.zip`
(the file name the update banner looks for) and creates the `vX.Y.Z` tag and GitHub Release. If the tag
already exists it does nothing. `npm run release` does the same from a Windows PC with the `gh` CLI.

## Development

- Plain JavaScript, no build step. Load the repo folder unpacked and reload the extension after changes.
- Tests use the built-in Node test runner (Node 18+, no dependencies): `npm test`
- Layout: `background.js` (service worker), `sidepanel.*` and `panels/` (side panel UI), `lib/` (IFS, Flow and GitHub clients and logic), `recorder/` (Traffic Recorder and its viewer), `apimodule/` (OpenAPI → Flowscript), `content/` (Flow Designer content script), `scripts/` (release tooling), `docs/` (design specs, plans and the user guide).
- `firefox/` holds an older, partial Firefox (Manifest V2) port of the Projection Tracker and is not part of releases.
- New side panel tabs go into a group's `.tab-menu` in `sidepanel.html` and into `TABS` in `sidepanel.js`.

## Third-party code

MV3 extensions can't load remote scripts, so these libraries are vendored in [`lib/vendor/`](lib/vendor/VENDOR.md) under their own licenses:

| Library | Version | License |
|---|---|---|
| [Fuse.js](https://github.com/krisk/Fuse) | 7.0.0 | Apache-2.0 |
| [js-yaml](https://github.com/nodeca/js-yaml) | 4.1.0 | MIT |
| [sql-formatter](https://github.com/sql-formatter-org/sql-formatter) | 15.8.2 | MIT |

All are compatible with this project's MIT license.

## License

[MIT](LICENSE) © 2026 Johannes (Brasijoe)

Novacura Flow and IFS Cloud are products of their respective owners; this project is not affiliated with Novacura or IFS.
