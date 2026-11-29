import { buildSphericalLiquidGlobeSync } from "../dist/spherical-dataset.js";
import test from "node:test";
import assert from "node:assert/strict";
import { buildSphericalLiquidGlobe } from "../dist/index.js";

const fixture = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: "a",
      properties: {},
      geometry: {
        type: "LineString",
        coordinates: [
          [0, 0],
          [1, 1],
          [2, 0],
          [3, 1],
          [4, 0],
        ],
      },
    },
  ],
};
test("cooperative spherical preparation matches synchronous reference and reports progress", async () => {
  const progress = [];
  let yields = 0;
  const asyncEngine = await buildSphericalLiquidGlobe(fixture, {
    sliceMs: 0,
    yieldTurn: async () => {
      yields++;
    },
    onProgress: (p) => progress.push(p),
  });
  const syncEngine = buildSphericalLiquidGlobeSync(fixture);
  assert.ok(yields > 0);
  assert.ok(progress.some((p) => p.stage === "Spherical priorities"));
  assert.deepEqual(
    await asyncEngine.query({ level: 5 }),
    syncEngine.querySync({ level: 5 }),
  );
  assert.deepEqual(
    await asyncEngine.query({ level: 19 }),
    syncEngine.querySync({ level: 19 }),
  );
});
test("cooperative spherical preparation stops after a task-level abort", async () => {
  const controller = new AbortController();
  let yields = 0;
  await assert.rejects(
    buildSphericalLiquidGlobe(fixture, {
      signal: controller.signal,
      sliceMs: 0,
      yieldTurn: () =>
        new Promise((resolve) =>
          setTimeout(() => {
            yields++;
            controller.abort();
            resolve();
          }, 0),
        ),
    }),
    { name: "AbortError" },
  );
  assert.equal(yields, 1);
});

test("canonical spherical API returns promises and exposes slice diagnostics", async () => {
  const build = buildSphericalLiquidGlobe(fixture);
  assert.ok(build instanceof Promise);
  const engine = await build;
  const slices = [];
  const query = engine.query({
    level: 19,
    sliceMs: 0,
    onSlice: (ms) => slices.push(ms),
  });
  assert.ok(query instanceof Promise);
  assert.equal((await query).valid, true);
  assert.ok(slices.length > 0);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(engine.query({ signal: controller.signal }), {
    name: "AbortError",
  });
});
