import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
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
          coordinates: [
            [
              [0, 0],
              [10, 0],
              [10, 10],
              [0, 10],
              [0, 0],
            ],
          ],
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

test("active sources and configuration do not retain the previous identity", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const excluded = new Set([
    "src/main",
    "examples/globe/regional-data",
    "test/liquid-globe-identity.test.mjs",
    "liquid-globe-app/node_modules",
    "liquid-globe-app/dist",
    "liquid-globe-app/test-results",
    "liquid-globe-app/playwright-report",
  ]);
  const stale = [];
  const hasOldIdentity = (source) =>
    /quadstream/i.test(source) || /\bQSTR\b/.test(source);
  function inspect(path) {
    const absolute = join(root, path);
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      const child = join(absolute, entry.name);
      const name = relative(root, child).replaceAll("\\", "/");
      if (excluded.has(name) || entry.name === "node_modules") continue;
      if (entry.isDirectory()) {
        inspect(name);
      } else if (/\.(?:[cm]?[jt]s|tsx|json|html|css|ya?ml)$/.test(name)) {
        if (hasOldIdentity(readFileSync(child, "utf8"))) {
          stale.push(name);
        }
      }
    }
  }
  for (const directory of [
    "src",
    "bin",
    "examples",
    "scripts",
    "test",
    "liquid-globe-app",
    ".github/workflows",
  ]) {
    inspect(directory);
  }
  for (const path of ["package.json", "package-lock.json"]) {
    if (hasOldIdentity(readFileSync(join(root, path), "utf8"))) {
      stale.push(path);
    }
  }
  assert.deepEqual(stale, []);
});
