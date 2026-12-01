// Pin Step: the stored pins ({ on, size, pins, flow } under "stepPins" in chrome.storage.local) and how a step is
// added to them. Shared by the side panel (Pin current step) and the background worker (the Pin Step button in the
// Designer's step window), so both pin exactly the same way.
(function (global) {
  const KEY = "stepPins";
  const MAX_PER_FLOW = 6;

  /** The pin for an open step as the Designer's content script read it ({ title, heading, page, at, editors, fields, outputs }). */
  function makePin(flow, step, now) {
    return { id: String(now || Date.now()), flow, title: step.title, heading: step.heading, page: step.page, key: `${step.title}`, at: step.at, editors: step.editors || [], fields: step.fields || [], outputs: step.outputs || [], expanded: false };
  }

  /** `state` with the step pinned: newest first, an older pin of the same step replaced, at most 6 per flow. */
  function addPin(state, flow, step, now) {
    const st = { on: true, size: 12, pins: [], flow: null, ...(state || {}) };
    const pin = makePin(flow, step, now);
    let pins = [pin, ...(st.pins || []).filter((p) => !(p.flow === pin.flow && p.key === pin.key))];
    let count = 0;
    pins = pins.filter((p) => p.flow !== flow || ++count <= MAX_PER_FLOW);
    return { ...st, flow, pins };
  }

  const api = { KEY, MAX_PER_FLOW, makePin, addPin };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof global !== "undefined") global.StepPinStore = api;
})(typeof window !== "undefined" ? window : globalThis);
