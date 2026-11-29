import test from "node:test";
import assert from "node:assert/strict";
import { buildSphericalLiquidGlobe } from "../dist/index.js";
import { buildRegionalLiquidGlobe } from "../examples/globe/shared-regional-worker.mjs";

const line = (id, lon, lat = 60) => ({
  type: "Feature",
  id,
  properties: {},
  geometry: {
    type: "LineString",
    coordinates: [
      [lon, lat],
      [100, 0],
    ],
  },
});
// More clustered near-duplicate vertices than the default level can place in
// one finest cell. Real administrative datasets mix duplicated survey points
// with dense coastlines and exhaust the default resolution the same way.
const adjacent = {
  type: "FeatureCollection",
  features: Array.from({ length: 25 }, (_, i) => line(String(i), i * 1e-7)),
};
const spread = {
  type: "FeatureCollection",
  features: [
    {
      ...line("a", 0),
      geometry: {
        type: "LineString",
        coordinates: [
          [0, 0],
          [10, 0],
        ],
      },
    },
    {
      ...line("b", 40),
      geometry: {
        type: "LineString",
        coordinates: [
          [40, 0],
          [50, 0],
        ],
      },
    },
  ],
};

test("regional worker escalates spherical resolution past the default capacity", async () => {
  await assert.rejects(
    buildSphericalLiquidGlobe(adjacent, { maxLevel: 20 }),
    /capacity exceeded/,
    "the default level must still fail explicitly",
  );
  const engine = await buildRegionalLiquidGlobe(adjacent.features, {});
  assert.ok(
    engine.priorities.maxLevel > 20,
    "engine maxLevel escalated above the default",
  );
  assert.ok(
    engine.priorities.maxLevel <= 26,
    "engine maxLevel stays supported",
  );
  const selected = await engine.query({ level: 19, sliceMs: 4 });
  assert.equal(selected.valid, true);
  assert.equal(selected.geojson.features.length, adjacent.features.length);
});

test("regional worker keeps the default level when nothing collides", async () => {
  const engine = await buildRegionalLiquidGlobe(spread.features, {});
  assert.equal(engine.priorities.maxLevel, 20);
});

test("escalation reuses one topology instead of rebuilding each attempt", async () => {
  const stages = [];
  const engine = await buildRegionalLiquidGlobe(adjacent.features, {
    onProgress: (progress) => stages.push(progress.stage),
  });
  assert.ok(engine.priorities.maxLevel > 20);
  assert.equal(
    stages.filter((stage) => stage === "Construct topology").length,
    1,
    "topology is built once across escalation",
  );
  assert.ok(
    stages.filter((stage) => stage === "Increase regional resolution").length >
      0,
    "escalation announces a progress stage: " + JSON.stringify(stages),
  );
});

test("library escalation option is opt-in and returns a valid dataset", async () => {
  await assert.rejects(
    buildSphericalLiquidGlobe(adjacent, { maxLevel: 20 }),
    /capacity exceeded/,
  );
  const engine = await buildSphericalLiquidGlobe(adjacent, {
    maxLevel: 20,
    escalateCapacity: true,
  });
  assert.ok(engine.priorities.maxLevel > 20);
  assert.equal((await engine.query({ level: 19 })).valid, true);
});
