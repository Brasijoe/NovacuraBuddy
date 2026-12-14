/** AI handoff: what the importer could not migrate, written as files a Claude Code session can read.
 *  Pure functions (no browser APIs) so they are testable; the panel writes the files into the folder
 *  the user picked. Stubs are script steps that still hold an UNRESOLVED_MIGRATION_<Kind>_<id>() marker. */
const MARKER = /UNRESOLVED_MIGRATION_([A-Za-z]+)_([^()\s]+)\(\)/;

function collectStubs(flow, emitted) {
  const warnings = emitted.warnings || [];
  const stubs = [];
  for (const entry of emitted.data || []) {
    if (entry.type !== "step-created" || entry.stepType !== "script") continue;
    const script = entry.configuration && entry.configuration.script;
    const m = script && MARKER.exec(script);
    if (!m) continue;
    const [, kind, classicItemId] = m;
    stubs.push({
      flow: flow.name,
      stepId: entry.id,
      stepLabel: entry.label,
      kind,
      classicItemId,
      targetVariable: entry.configuration.targetVariableName,
      script,
      warnings: warnings.filter((w) => new RegExp(`Item ${classicItemId.replace(/[^\w]/g, "\\$&")}\\b`).test(w))
    });
  }
  return stubs;
}

const safe = (name) => String(name || "flow").replace(/[^\w.-]+/g, "_");

const README = (sourceName) => `# Migration handoff

Source file: ${sourceName || "(unknown)"} (copied to source/ when the tool had it).
Written by Novacura Buddy's Classic migration tab. Each flow folder has stubs.json: steps the importer
could not migrate. A stub is a script step whose script is \`return UNRESOLVED_MIGRATION_<Kind>_<id>();\`.

## Task
For each stub: find the Classic step (classicItemId) in the source file, write FlowScript 2 for it, and
check it before it goes anywhere. Replace only that step's script. Never resend a whole flow into an
existing item (the Designer save appends). Put your answers in answers/<flow>.json as
[{ "stepId": "...", "script": "...", "notes": "..." }].

## Rules
- Keep the stub's targetVariable and its result type so later steps still compile.
- If a step cannot be done, keep the stub and write why in notes.
- Flow 6 vs FlowScript 2: \`&\` joins text, \`+\` is numbers only; \`open Seq;\` before filter/map; \`x == null\` treats
  false/0/'' as null (use \`x is null\` otherwise); enums print with \`.name\`.
`;

function buildHandoff({ sourceName, flows }) {
  const files = [{ path: "README.md", content: README(sourceName) }];
  const all = [];
  for (const f of flows) {
    all.push(...f.stubs);
    files.push({ path: `flows/${safe(f.name)}/stubs.json`, content: JSON.stringify({ flow: f.name, itemId: f.itemId || null, stubs: f.stubs, warnings: f.warnings || [] }, null, 2) });
  }
  files.push({ path: "stubs.json", content: JSON.stringify({ source: sourceName || null, count: all.length, stubs: all }, null, 2) });
  return files;
}

export { collectStubs, buildHandoff };
