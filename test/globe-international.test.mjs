import test from "node:test";
import assert from "node:assert/strict";
import {
  regionalConfig,
  loadRegionalCatalog,
  createRegionalLayers,
  regionalQuadtreeColor,
} from "../examples/globe/regional.mjs";

test("regional quadtree palette is stable, bright and has twelve distinct colors", () => {
  const ids = Array.from(
    { length: 26 * 26 },
    (_, i) =>
      "a" +
      String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26)) +
      "-adm1",
  );
  const colors = ids.map(regionalQuadtreeColor);
  assert.deepEqual(ids.map(regionalQuadtreeColor), colors);
  const palette = new Set(colors);
  assert.equal(palette.size, 12);
  const luminance = (hex) => {
    const channels = hex
      .slice(1)
      .match(/../g)
      .map((s) => parseInt(s, 16) / 255);
    return channels.reduce(
      (sum, c, i) =>
        sum +
        [0.2126, 0.7152, 0.0722][i] *
          (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4),
      0,
    );
  };
  for (const color of palette) {
    assert.match(color, /^#[0-9a-f]{6}$/);
    assert.notEqual(color, "#ffff00");
    assert.ok(Math.abs(luminance(color) - 0.78) < 0.005, color);
    assert.ok(luminance(color) >= luminance("#00f5ff"), color);
  }
});

const record = (iso, level = "ADM1", cx = 1) => {
  const id = iso.toLowerCase() + "-" + level.toLowerCase();
  return {
    iso,
    level,
    id,
    file: id + "-0123456789abcdef.json",
    object: "regions",
    caps: [{ cx, cy: 0, cz: 0, radiusRad: 0.1 }],
  };
};
const load = (records) =>
  loadRegionalCatalog(async () => ({
    ok: true,
    json: async () => ({ version: "gb80", records }),
  }));
test("catalog accepts valid entries and rejects unsafe paths, duplicate IDs and USA", async () => {
  const r = record("CAN");
  assert.deepEqual(await load([r]), [r]);
  await assert.rejects(load([{ ...r, file: "../bad.json" }]));
  await assert.rejects(load([r, r]));
  await assert.rejects(load([record("USA")]));
  await assert.rejects(
    load([{ ...r, caps: [{ cx: 2, cy: 0, cz: 0, radiusRad: 0 }] }]),
  );
});
test("international configuration uses existing ADM zoom thresholds", () => {
  const catalog = [record("CAN"), record("CAN", "ADM2")];
  const all = regionalConfig({ catalog });
  assert.equal(all.length, 4);
  assert.deepEqual(
    all.filter((x) => x.international).map((x) => x.enter),
    [3, 6],
  );
  assert.equal(regionalConfig({ catalog, counties: false }).length, 2);
  assert.match(all.find((x) => x.international).url, /can-adm1-/);
});
test("international workers are admitted, evicted and stale replies ignored", () => {
  const workers = [];
  const configs = regionalConfig({
    catalog: [record("CAN"), record("BRA"), record("IND")],
  }).filter((x) => x.international);
  const layers = createRegionalLayers({
    configs,
    maxInternationalWorkers: 2,
    maxWarmInternationalWorkers: 0,
    createWorker: () => {
      const w = {
        postMessage() {},
        terminate() {
          this.terminated = true;
        },
      };
      workers.push(w);
      return w;
    },
  });
  const view = {
    initialScale: 100,
    scale: 600,
    width: 200,
    height: 200,
    rotation: [0, 0, 0],
  };
  const options = { enabled: true, original: false, level: 6 };
  layers.update(view, options);
  assert.equal(workers.length, 2);
  layers.update({ ...view, rotation: [180, 0, 0] }, options);
  assert.ok(workers.every((w) => w.terminated));
  workers[0].onmessage({ data: { type: "ready", original: {} } });
  assert.ok(layers.status().every((s) => s.phase === "idle"));
  layers.update(view, options);
  assert.equal(workers.length, 4);
  layers.reset();
  assert.ok(workers.every((w) => w.terminated));
});

test("international ADM1 and ADM2 layers reject obsolete LOD frames", () => {
  const workers = [];
  const configs = regionalConfig({
    catalog: [record("CAN"), record("CAN", "ADM2")],
  }).filter((config) => config.international);
  const layers = createRegionalLayers({
    configs,
    createWorker: () => {
      const worker = {
        sent: [],
        postMessage(message) {
          this.sent.push(message);
        },
        terminate() {},
      };
      workers.push(worker);
      return worker;
    },
  });
  const view = {
    initialScale: 100,
    scale: 800,
    width: 200,
    height: 200,
    rotation: [0, 0, 0],
  };
  const update = (level) =>
    layers.update(view, {
      enabled: true,
      original: false,
      level,
    });
  const send = (worker, level) =>
    worker.onmessage({
      data: { type: "frame", level, geometry: { level } },
    });
  const rendered = () => layers.status().map((layer) => layer.rendered);
  update(6);
  assert.equal(workers.length, 2);
  for (const worker of workers) {
    worker.onmessage({ data: { type: "ready", original: {} } });
    assert.equal(worker.sent.at(-1).level, 9);
    send(worker, 9);
  }
  assert.deepEqual(rendered(), [9, 9]);
  update(10);
  update(7);
  for (const worker of workers) {
    assert.equal(worker.sent.at(-1).level, 13);
    send(worker, 13);
    assert.equal(worker.sent.at(-1).level, 10);
  }
  assert.deepEqual(rendered(), [9, 9]);
  assert.deepEqual(
    update(7).map((overlay) => overlay.geometry.level),
    [9, 9],
  );
  for (const worker of workers) send(worker, 10);
  assert.deepEqual(rendered(), [10, 10]);
  layers.reset();
});

test("international workers remain warm across repeated zoom reversals", () => {
  const workers = [];
  const configs = regionalConfig({ catalog: [record("CAN")] }).filter(
    (config) => config.international,
  );
  const layers = createRegionalLayers({
    configs,
    createWorker: () => {
      const worker = {
        sent: [],
        postMessage(message) {
          this.sent.push(message);
        },
        terminate() {
          this.terminated = true;
        },
      };
      workers.push(worker);
      return worker;
    },
  });
  const view = {
    initialScale: 100,
    scale: 600,
    width: 200,
    height: 200,
    rotation: [0, 0, 0],
  };
  const options = { enabled: true, original: true, level: 6 };
  layers.update(view, options);
  const original = {
    type: "MultiLineString",
    coordinates: [
      [
        [0, 0],
        [1, 1],
      ],
    ],
  };
  workers[0].onmessage({ data: { type: "ready", original } });
  assert.deepEqual(layers.update(view, options), []);
  workers[0].onmessage({
    data: { type: "frame", level: 9, geometry: original },
  });
  for (let i = 0; i < 10; i++) {
    assert.deepEqual(layers.update({ ...view, scale: 100 }, options), []);
    assert.equal(layers.cacheStats().warmWorkers, 1);
    assert.equal(layers.update(view, options)[0].geometry, original);
  }
  assert.equal(workers.length, 1);
  assert.equal(layers.cacheStats().builds, 1);
  layers.reset();
  assert.ok(workers[0].terminated);
});

test("evicted regional worker restarts from cached mesh", () => {
  const workers = [];
  const layers = createRegionalLayers({
    configs: regionalConfig({ catalog: [record("CAN")] }).filter(
      (c) => c.international,
    ),
    maxWarmInternationalWorkers: 0,
    createWorker: () => {
      const worker = {
        sent: [],
        postMessage(message) {
          this.sent.push(message);
        },
        terminate() {
          this.terminated = true;
        },
      };
      workers.push(worker);
      return worker;
    },
  });
  const view = {
    initialScale: 100,
    scale: 600,
    width: 200,
    height: 200,
    rotation: [0, 0, 0],
  };
  const options = { enabled: true, original: true, level: 6 };
  layers.update(view, options);
  const original = {
    type: "MultiLineString",
    coordinates: [
      [
        [0, 0],
        [1, 1],
      ],
    ],
  };
  workers[0].onmessage({ data: { type: "ready", original } });
  assert.deepEqual(layers.update(view, options), []);
  workers[0].onmessage({
    data: { type: "frame", level: 9, geometry: original },
  });
  layers.update({ ...view, scale: 100 }, options);
  assert.ok(workers[0].terminated);
  assert.equal(layers.update(view, options)[0].geometry, original);
  assert.equal(workers.length, 1); // exact cached frame needs no worker
  layers.update(view, { ...options, level: 7 });
  assert.equal(workers[1].sent[0].original, original);
  assert.equal(layers.cacheStats().preparedHits, 1);
  layers.reset();
});

test("all eligible countries render with bounded workers, strict frames and colored trees", () => {
  const workers = [];
  const configs = regionalConfig({
    catalog: ["CAN", "BRA", "IND", "DEU", "FRA", "ITA", "ESP", "POL"].map(
      (iso) => record(iso),
    ),
  }).filter((config) => config.international);
  const layers = createRegionalLayers({
    configs,
    maxInternationalWorkers: 2,
    maxWarmInternationalWorkers: 0,
    createWorker: () => {
      const worker = {
        sent: [],
        postMessage(message) {
          this.sent.push(message);
        },
        terminate() {
          this.terminated = true;
        },
      };
      workers.push(worker);
      return worker;
    },
  });
  const view = {
    initialScale: 100,
    scale: 600,
    width: 200,
    height: 200,
    rotation: [0, 0, 0],
  };
  const options = { enabled: true, original: true, level: 6 };
  const raw = {
    type: "MultiLineString",
    coordinates: [
      [
        [0, 0],
        [1, 1],
      ],
    ],
  };
  const tree = [{ face: "+X", level: 1, i: 0, j: 0 }];
  assert.deepEqual(layers.update(view, options), []);
  assert.equal(layers.cacheStats().eligibleLayers, 8);
  for (let i = 0; i < 8; i++) {
    const worker = workers[i];
    assert.ok(worker);
    worker.onmessage({
      data: { type: "ready", original: raw, quadtree: tree },
    });
    assert.equal(layers.update(view, options).length, i);
    const id = worker.sent[0].config.id;
    worker.onmessage({ data: { type: "frame", level: 9, geometry: { id } } });
    const overlays = layers.update(view, options);
    assert.equal(overlays.length, i + 1);
    assert.ok(
      overlays.every(
        (o) =>
          o.geometry !== raw &&
          o.quadtree === tree &&
          o.quadtreeLevel === 9 &&
          o.quadtreeColor === regionalQuadtreeColor(o.geometry.id),
      ),
    );
    assert.ok(layers.cacheStats().activeWorkers <= 2);
  }
  assert.equal(layers.cacheStats().renderedLayers, 8);
  assert.equal(layers.cacheStats().queuedLayers, 0);
  layers.reset();
});

test("failed regional processing never exposes original geometry", () => {
  let worker;
  const layers = createRegionalLayers({
    configs: regionalConfig({ catalog: [record("CAN")] }).filter(
      (c) => c.international,
    ),
    createWorker: () => (worker = { postMessage() {}, terminate() {} }),
  });
  const view = {
    initialScale: 100,
    scale: 600,
    width: 200,
    height: 200,
    rotation: [0, 0, 0],
  };
  const options = { enabled: true, original: true, level: 6 };
  const raw = { type: "MultiLineString", coordinates: [] };
  layers.update(view, options);
  worker.onmessage({ data: { type: "ready", original: raw } });
  assert.deepEqual(layers.update(view, options), []);
  worker.onmessage({
    data: { type: "frame", level: 9, geometry: raw, warning: "invalid" },
  });
  assert.deepEqual(layers.update(view, options), []);
  assert.equal(layers.cacheStats().failedLayers, 1);
  layers.reset();
});

test("Canada loading parent follows queue, worker, first frame, cache and failure", () => {
  const workers = [];
  const layers = createRegionalLayers({
    configs: regionalConfig({ catalog: [record("CAN"), record("BRA")] }).filter(
      (config) => config.international,
    ),
    maxInternationalWorkers: 1,
    createWorker: () => {
      const worker = {
        sent: [],
        postMessage(m) {
          this.sent.push(m);
        },
        terminate() {},
      };
      workers.push(worker);
      return worker;
    },
  });
  const view = {
    initialScale: 100,
    scale: 600,
    width: 200,
    height: 200,
    rotation: [0, 0, 0],
  };
  const options = { enabled: true, level: 6 };
  const countries = () =>
    layers
      .loadingParents()
      .map((p) => p.country)
      .sort();
  layers.update(view, options);
  assert.deepEqual(countries(), ["BRA", "CAN"]);
  assert.equal(workers.length, 1);
  const raw = {
    type: "MultiLineString",
    coordinates: [
      [
        [0, 0],
        [1, 1],
      ],
    ],
  };
  const first = workers[0];
  const country = first.sent[0].config.country;
  first.onmessage({ data: { type: "ready", original: raw } });
  assert.ok(countries().includes(country));
  first.onmessage({ data: { type: "frame", level: 9, geometry: raw } });
  assert.ok(!countries().includes(country));
  layers.update(view, options);
  assert.equal(workers.length, 2);
  workers[1].onmessage({ data: { error: "network failed" } });
  assert.deepEqual(countries(), []);
  layers.update(view, { ...options, level: 7 });
  assert.deepEqual(countries(), []); // Existing coarse frame remains visible.
  layers.update(view, { ...options, enabled: false });
  assert.deepEqual(countries(), []);
  layers.reset();
  assert.deepEqual(countries(), []);
});
test("zoom-out keeps US states, US counties and international boundaries drawable", () => {
  const workers = [];
  const configs = regionalConfig({
    catalog: [record("CAN"), record("CAN", "ADM2")],
  });
  const layers = createRegionalLayers({
    configs,
    createWorker: () => {
      const worker = {
        sent: [],
        postMessage(message) {
          this.sent.push(message);
        },
        terminate() {},
      };
      workers.push(worker);
      return worker;
    },
  });
  // Wide viewport so both the USA and the lon=0 international caps are visible.
  const view = {
    initialScale: 100,
    scale: 800,
    width: 2000,
    height: 2000,
    rotation: [0, 0, 0],
  };
  const options = { enabled: true, level: 9 };
  const ids = () => workers.map((worker) => worker.sent[0].config.id).sort();
  assert.deepEqual(layers.update(view, options), []);
  assert.deepEqual(ids(), ["can-adm1", "can-adm2", "us-counties", "us-states"]);

  const raw = {
    type: "MultiLineString",
    coordinates: [
      [
        [0, 0],
        [1, 1],
      ],
    ],
  };
  for (const worker of workers)
    worker.onmessage({ data: { type: "ready", original: raw } });
  // Genuinely unloaded datasets still report a parent while they have no frame.
  assert.deepEqual(
    layers
      .loadingParents()
      .map((parent) => parent.country)
      .sort(),
    ["CAN", "USA"],
  );
  for (const worker of workers)
    worker.onmessage({
      data: {
        type: "frame",
        level: 12,
        geometry: { id: worker.sent[0].config.id, level: 12 },
      },
    });
  assert.equal(layers.update(view, options).length, 4);
  assert.deepEqual(layers.loadingParents(), []);

  // Zoom out: request the coarser level, but keep the rendered frame visible.
  const zoomedOut = layers.update(view, { ...options, level: 7 });
  assert.equal(zoomedOut.length, 4);
  assert.ok(zoomedOut.every((overlay) => overlay.geometry.level === 12));
  assert.deepEqual(layers.loadingParents(), []);
  assert.ok(
    workers.every(
      (worker) =>
        worker.sent.at(-1).type === "query" && worker.sent.at(-1).level === 10,
    ),
  );

  for (const worker of workers)
    worker.onmessage({
      data: {
        type: "frame",
        level: 10,
        geometry: { id: worker.sent[0].config.id, level: 10 },
      },
    });
  const refined = layers.update(view, { ...options, level: 7 });
  assert.equal(refined.length, 4);
  assert.ok(refined.every((overlay) => overlay.geometry.level === 10));
  layers.reset();
});
test("zoom-out keeps the focused county mesh drawable", () => {
  const workers = [];
  const layers = createRegionalLayers({
    configs: regionalConfig(),
    createWorker: () => {
      const worker = {
        sent: [],
        postMessage(message) {
          this.sent.push(message);
        },
        terminate() {},
      };
      workers.push(worker);
      return worker;
    },
  });
  const view = {
    initialScale: 100,
    scale: 800,
    width: 2000,
    height: 2000,
    rotation: [0, 0, 0],
  };
  const options = {
    enabled: true,
    level: 9,
    focus: { country: "USA", state: "48" },
  };
  assert.deepEqual(layers.update(view, options), []);
  assert.deepEqual(workers.map((worker) => worker.sent[0].config.id).sort(), [
    "us-counties-48",
    "us-states",
  ]);

  const raw = {
    type: "MultiLineString",
    coordinates: [
      [
        [0, 0],
        [1, 1],
      ],
    ],
  };
  for (const worker of workers) {
    worker.onmessage({ data: { type: "ready", original: raw } });
    worker.onmessage({
      data: {
        type: "frame",
        level: 12,
        geometry: { id: worker.sent[0].config.id, level: 12 },
      },
    });
  }
  assert.equal(layers.update(view, options).length, 2);
  const zoomedOut = layers.update(view, { ...options, level: 7 });
  assert.equal(zoomedOut.length, 2);
  assert.ok(zoomedOut.every((overlay) => overlay.geometry.level === 12));
  assert.deepEqual(layers.loadingParents(), []);
  layers.reset();
});
