const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("./step-pin-store.js");

test("addPin puts the step first and replaces an older pin of the same step", () => {
  let st = S.addPin(null, "f1", { title: "A", editors: [], fields: [] }, 1);
  st = S.addPin(st, "f1", { title: "B" }, 2);
  st = S.addPin(st, "f1", { title: "A", page: "new" }, 3);
  assert.deepEqual(st.pins.map((p) => p.title), ["A", "B"]);
  assert.equal(st.pins[0].page, "new");
  assert.equal(st.flow, "f1");
});

test("addPin keeps at most 6 pins per flow and leaves other flows alone", () => {
  let st = null;
  for (let i = 0; i < 8; i++) st = S.addPin(st, "f1", { title: `S${i}` }, i + 1);
  st = S.addPin(st, "f2", { title: "X" }, 100);
  assert.equal(st.pins.filter((p) => p.flow === "f1").length, 6);
  assert.equal(st.pins.filter((p) => p.flow === "f2").length, 1);
  assert.equal(st.pins.find((p) => p.flow === "f1").title, "S7");
});
