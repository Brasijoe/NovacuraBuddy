/** Included-workflow references to versions the archive lacks (an export may leave out older
 *  versions). Same idea as w2c's rules V1/V2: take the archive's flow whose start parameters are
 *  the same as the ones the reference passes; prefer the one whose name matches the step label,
 *  then the one used most. Returns { aliases: Map(missingVersionId -> flowVersionId),
 *  substitutions: [{ missing, target, label, referencedBy, candidates }] } and leaves references
 *  without a matching flow unresolved. */
import { collectAllItems, decodeIncludedWorkflow } from "./classicDecoder.js";

const norm = (text) => (text || "").replace(/\s+/g, "").toLowerCase();

function referencesOf(flow) {
  const refs = [];
  for (const item of collectAllItems(flow.items)) {
    if (item.stepType !== "IncludedWorkflowItem" || !item.tagNode) continue;
    const ref = decodeIncludedWorkflow(item.tagNode);
    if (ref.versionIdentifier) refs.push({ ref, label: item.label || "" });
  }
  return refs;
}

function resolveMissingVersions(flows) {
  const known = new Set(flows.map((f) => f.versionIdentifier));
  const usage = new Map(); // flow versionIdentifier -> how often it is referenced
  const missing = new Map(); // missing id -> { schema, labels:Set, flows:Set }
  for (const flow of flows) {
    for (const { ref, label } of referencesOf(flow)) {
      if (known.has(ref.versionIdentifier)) {
        usage.set(ref.versionIdentifier, (usage.get(ref.versionIdentifier) || 0) + 1);
        continue;
      }
      const entry = missing.get(ref.versionIdentifier) || { schema: ref.startParametersSchema || "", labels: new Set(), flows: new Set(), referrers: new Set() };
      entry.labels.add(label);
      entry.flows.add(flow.name);
      entry.referrers.add(flow.versionIdentifier);
      missing.set(ref.versionIdentifier, entry);
    }
  }
  const aliases = new Map();
  const substitutions = [];
  for (const [missingId, entry] of missing) {
    const schema = norm(entry.schema);
    if (!schema) continue;
    let candidates = flows.filter((f) => norm(f.header && f.header.startParametersSchema) === schema && !entry.referrers.has(f.versionIdentifier));
    if (!candidates.length) continue;
    const labels = [...entry.labels].map((l) => l.toLowerCase().replace(/\(\d+\)$/, "").trim());
    const byName = candidates.filter((f) => labels.some((l) => l && f.name.toLowerCase().includes(l)));
    if (byName.length) candidates = byName;
    candidates.sort((a, b) => (usage.get(b.versionIdentifier) || 0) - (usage.get(a.versionIdentifier) || 0));
    const target = candidates[0];
    aliases.set(missingId, target.versionIdentifier);
    substitutions.push({ missing: missingId, target: target.versionIdentifier, targetName: target.name, labels: [...entry.labels], referencedBy: [...entry.flows], ambiguous: candidates.length > 1 });
  }
  return { aliases, substitutions };
}

export { resolveMissingVersions };
