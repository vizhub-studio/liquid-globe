import test from "node:test";
import assert from "node:assert/strict";
import * as d3 from "d3";
import {
  PULSE_JITTER,
  PULSE_PERIOD_MS,
  pulseTiming,
  subdivisionPulseAlpha,
} from "../examples/globe/pulse.mjs";
import {
  createGlobeRenderer,
  subdivisionPulseAlpha as reexported,
} from "../examples/globe/map.mjs";

const KEYS = ["CAN", "USA", "MEX", "BRA", "USA:06", "USA:36"];

test("map.mjs still exports the pulse function", () => {
  assert.equal(reexported, subdivisionPulseAlpha);
});

test("without a key the pulse is the original 500 ms square wave", () => {
  assert.equal(subdivisionPulseAlpha(0), 0.03);
  assert.equal(subdivisionPulseAlpha(499), 0.03);
  assert.equal(subdivisionPulseAlpha(500), -0.03);
  assert.equal(subdivisionPulseAlpha(1000), 0.03);
});

test("reduced motion is static for every key", () => {
  for (const key of [undefined, ...KEYS]) {
    assert.equal(subdivisionPulseAlpha(0, true, key), 0.045);
    assert.equal(subdivisionPulseAlpha(777, true, key), 0.045);
  }
});

test("timing is deterministic and within +/-15 % of 500 ms", () => {
  const low = PULSE_PERIOD_MS * (1 - PULSE_JITTER),
    high = PULSE_PERIOD_MS * (1 + PULSE_JITTER);
  for (const key of KEYS) {
    const a = pulseTiming(key),
      b = pulseTiming(key);
    assert.deepEqual(a, b);
    assert.ok(a.period >= low && a.period <= high, key + " period " + a.period);
    assert.ok(a.offset >= 0 && a.offset < a.period, key + " offset");
  }
  assert.ok(new Set(KEYS.map((k) => pulseTiming(k).period)).size >= 3);
});

test("different polygons pulse out of step, each steadily", () => {
  const wave = (key) => {
    const out = [];
    for (let t = 0; t < 6000; t += 25) out.push(subdivisionPulseAlpha(t, false, key));
    return out;
  };
  assert.notDeepEqual(wave("CAN"), wave("USA"));
  assert.notDeepEqual(wave("USA:06"), wave("USA:36"));
  assert.deepEqual(wave("CAN"), wave("CAN"));
  // It still alternates: both signs appear and every value is +/-0.03.
  const seen = new Set(wave("MEX"));
  assert.deepEqual([...seen].sort(), [-0.03, 0.03]);
});

function makeCtx() {
  const noop = () => {};
  const fills = [];
  const ctx = {
    fills,
    setTransform: noop,
    clearRect: noop,
    save: noop,
    restore: noop,
    clip: noop,
    createRadialGradient: () => ({ addColorStop: noop }),
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    closePath: noop,
    arc: noop,
    fill: () => fills.push([ctx.fillStyle, ctx.globalAlpha]),
    stroke: noop,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
  };
  return ctx;
}
const square = {
  type: "Polygon",
  coordinates: [
    [
      [-5, -5],
      [-5, 5],
      [5, 5],
      [5, -5],
      [-5, -5],
    ],
  ],
};
const view = {
  width: 800,
  height: 600,
  rotation: [0, 0, 0],
  scale: 250,
  translation: [400, 300],
};
const overlay = (fills) =>
  fills.filter(([color]) => color === "#ffffff" || color === "#000000");

test("renderer asks for one alpha per loading country", () => {
  const ctx = makeCtx(),
    keys = [];
  const render = createGlobeRenderer(d3, ctx);
  const fc = {
    type: "FeatureCollection",
    features: [
      { type: "Feature", id: "124", properties: {}, geometry: square },
      { type: "Feature", id: "840", properties: {}, geometry: square },
    ],
  };
  render(
    {
      ...view,
      loadingParents: [{ country: "CAN" }, { country: "USA" }],
      loadingPulseAlpha: (key) => {
        keys.push(key);
        return key === "CAN" ? 0.03 : -0.02;
      },
    },
    fc,
  );
  assert.deepEqual(keys, ["CAN", "USA"]);
  assert.deepEqual(overlay(ctx.fills), [
    ["#ffffff", 0.03],
    ["#000000", 0.02],
  ]);
});

test("renderer keys loading US states as country:stateId", () => {
  const ctx = makeCtx(),
    keys = [];
  const render = createGlobeRenderer(d3, ctx);
  const fc = {
    type: "FeatureCollection",
    features: [{ type: "Feature", id: "840", properties: {}, geometry: square }],
  };
  render(
    {
      ...view,
      loadingParents: [{ country: "USA", stateId: "36" }],
      loadingStateFeatures: new Map([
        ["36", { type: "Feature", properties: {}, geometry: square }],
      ]),
      loadingPulseAlpha: (key) => {
        keys.push(key);
        return 0.03;
      },
    },
    fc,
  );
  assert.deepEqual(keys, ["USA:36"]);
  assert.deepEqual(overlay(ctx.fills), [["#ffffff", 0.03]]);
});

test("a function that returns 0 skips that polygon; numbers still work", () => {
  const fc = {
    type: "FeatureCollection",
    features: [{ type: "Feature", id: "124", properties: {}, geometry: square }],
  };
  const state = { ...view, loadingParents: [{ country: "CAN" }] };
  const idle = makeCtx();
  createGlobeRenderer(d3, idle)({ ...state, loadingPulseAlpha: () => 0 }, fc);
  assert.deepEqual(overlay(idle.fills), []);
  const numeric = makeCtx();
  createGlobeRenderer(d3, numeric)({ ...state, loadingPulseAlpha: -0.03 }, fc);
  assert.deepEqual(overlay(numeric.fills), [["#000000", 0.03]]);
});
