import test from "node:test";
import assert from "node:assert/strict";
import { collectStubs, buildHandoff } from "./handoff.js";

const emitted = {
  data: [
    { type: "step-created", id: "s1", stepType: "script", label: "AEB Check", configuration: { script: "return UNRESOLVED_MIGRATION_IncludedWorkflow_11();", targetVariableName: "R" } },
    { type: "step-created", id: "s2", stepType: "script", label: "ok", configuration: { script: "return 1;" } },
    { type: "arrow-created", id: "a1" }
  ],
  warnings: ["IncludedWorkflowItem 11 (AEB Check) could not emit", "IncludedWorkflowItem 111 (other)"]
};

test("collectStubs finds marker steps and their own warnings only", () => {
  const stubs = collectStubs({ name: "Lead" }, emitted);
  assert.equal(stubs.length, 1);
  assert.equal(stubs[0].kind, "IncludedWorkflow");
  assert.equal(stubs[0].classicItemId, "11");
  assert.deepEqual(stubs[0].warnings, ["IncludedWorkflowItem 11 (AEB Check) could not emit"]);
});

test("buildHandoff writes a readme, per-flow files and a summary", () => {
  const files = buildHandoff({ sourceName: "x.wap", flows: [{ name: "Lead / A", stubs: collectStubs({ name: "Lead" }, emitted) }] });
  assert.deepEqual(files.map((f) => f.path), ["README.md", "flows/Lead_A/stubs.json", "stubs.json"]);
  assert.equal(JSON.parse(files[2].content).count, 1);
});
