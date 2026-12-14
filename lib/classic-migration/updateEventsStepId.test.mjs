import test from "node:test";
import assert from "node:assert/strict";
import { overwriteEvents } from "./updateEvents.js";

test("overwrite: step-deleted carries stepId, arrow-deleted only id", () => {
  const existing = [{ type: "step-created", id: "s1" }, { type: "step-created", id: "s2" }, { type: "arrow-created", id: "a1" }];
  const fresh = [{ type: "step-created", id: "s1" }];
  const out = overwriteEvents(existing, fresh);
  assert.deepEqual(out.find((e) => e.type === "step-deleted"), { type: "step-deleted", id: "s2", stepId: "s2" });
  assert.deepEqual(out.find((e) => e.type === "arrow-deleted"), { type: "arrow-deleted", id: "a1" });
});
