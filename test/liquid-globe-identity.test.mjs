import assert from "node:assert/strict";
import test from "node:test";
import * as api from "../dist/index.js";

test("Liquid Globe uses its own public API and wire identity", async () => {
  const source = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        id: "square",
        properties: {},
        geometry: {
          type: "Polygon",
          coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]],
        },
      },
    ],
  };
  const dataset = await api.buildLiquidGlobe(source, { maxLevel: 8 });
  assert.ok(dataset instanceof api.LiquidGlobeDataset);
  const bundle = api.exportPartitions(dataset, { fileDepth: 2 });
  assert.equal(bundle.manifest.format, "liquid-globe");
  assert.equal(bundle.manifest.version, 1);
  assert.doesNotThrow(() => api.validateManifest(bundle.manifest));
  assert.doesNotThrow(() => new api.LiquidGlobeSession(bundle.manifest));
  const previous = { ...bundle.manifest, format: "quadstream" };
  assert.throws(() => api.validateManifest(previous), /manifest/i);
  assert.throws(() => new api.LiquidGlobeSession(previous), /manifest/i);
  for (const name of Object.keys(api)) {
    assert.doesNotMatch(name, /quadstream/i);
  }
});

test("partition encoder uses LGLB and rejects the retired magic", () => {
  const bytes = api.encodePartition([]);
  assert.deepEqual(Array.from(bytes.slice(0, 4)), [76, 71, 76, 66]);
  assert.deepEqual(api.decodePartition(bytes), []);
  const previous = new Uint8Array(bytes);
  previous.set([81, 83, 84, 82], 0);
  assert.throws(() => api.decodePartition(previous), /magic/i);
});
