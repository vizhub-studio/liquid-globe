import { buildLiquidGlobeSync } from "../dist/dataset.js";
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildLiquidGlobe,
  buildSphericalLiquidGlobe,
  exportPartitions,
  LiquidGlobeSession,
} from "../dist/index.js";

const line = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: "a",
      properties: {},
      geometry: {
        type: "LineString",
        coordinates: Array.from({ length: 4096 }, (_, i) => [
          i / 100,
          Math.sin(i / 10),
        ]),
      },
    },
  ],
};
const options = { maxLevel: 20 };
test("cooperative planar build and query match the reference", async () => {
  const sync = buildLiquidGlobeSync(line, options);
  const asyncDataset = await buildLiquidGlobe(line, {
    ...options,
    sliceMs: 0,
    yieldTurn: async () => {},
  });
  assert.deepEqual(asyncDataset.topology, sync.topology);
  assert.deepEqual(asyncDataset.quadtree, sync.quadtree);
  for (const level of [0, 5.5, 19])
    assert.deepEqual(
      await asyncDataset.query({
        level,
        sliceMs: 0,
        yieldTurn: async () => {},
      }),
      sync.querySync({ level }),
    );
});
test("planar and spherical queries can abort inside a single large feature", async () => {
  for (const dataset of [
    await buildLiquidGlobe(line),
    await buildSphericalLiquidGlobe(line),
  ]) {
    const controller = new AbortController();
    let turns = 0;
    await assert.rejects(
      dataset.query({
        level: 19,
        signal: controller.signal,
        sliceMs: 0,
        yieldTurn: () =>
          new Promise((resolve) =>
            setTimeout(() => {
              if (++turns === 3) controller.abort();
              resolve();
            }, 0),
          ),
      }),
      { name: "AbortError" },
    );
    assert.equal(turns, 3);
    assert.deepEqual(
      await dataset.query({ level: 19 }),
      dataset.querySync({ level: 19 }),
    );
  }
});
test("cooperative partition query is a stable snapshot during concurrent ingestion", async () => {
  const dataset = await buildLiquidGlobe(line);
  const bundle = exportPartitions(dataset, { fileDepth: 2 });
  const session = new LiquidGlobeSession(bundle.manifest);
  const before = await session.query({ level: 19 });
  let yielded = false;
  const observed = await session.query({
    level: 19,
    sliceMs: 0,
    yieldTurn: async () => {
      if (!yielded) {
        yielded = true;
        for (const [key, bytes] of bundle.partitions) session.load(key, bytes);
      }
    },
  });
  assert.ok(yielded);
  assert.deepEqual(observed, before);
  assert.deepEqual(
    await session.query({ level: 19 }),
    session.querySync({ level: 19 }),
  );
  assert.equal((await session.query({ level: 19 })).complete, true);
});

test("canonical planar build and session query are promises", async () => {
  const build = buildLiquidGlobe(line);
  assert.ok(build instanceof Promise);
  const dataset = await build;
  const query = dataset.query({ level: 19 });
  assert.ok(query instanceof Promise);
  assert.equal((await query).valid, true);
  const { manifest } = exportPartitions(dataset, { fileDepth: 2 });
  const session = new LiquidGlobeSession(manifest);
  const pending = session.query({ level: 19 });
  assert.ok(pending instanceof Promise);
  assert.equal((await pending).complete, false);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(buildLiquidGlobe(line, { signal: controller.signal }), {
    name: "AbortError",
  });
  await assert.rejects(session.query({ signal: controller.signal }), {
    name: "AbortError",
  });
});
