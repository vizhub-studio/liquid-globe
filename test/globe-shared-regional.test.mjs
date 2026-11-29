import test from "node:test";
import assert from "node:assert/strict";
import { createSharedRegionalLayers } from "../examples/globe/shared-regional.mjs";
import { regionalConfig } from "../examples/globe/regional.mjs";
import { packLines } from "../examples/globe/regional-wire.mjs";

const view = {
  rotation: [96, -39, 0],
  scale: 800,
  initialScale: 100,
  width: 200,
  height: 200,
  translation: [100, 100],
};
const tick = () => new Promise((resolve) => setImmediate(resolve));
const fixture = () => {
  const us = {
    ...regionalConfig({ counties: false })[0],
    id: "a",
    country: "USA",
    url: "https://example.com/a.json",
  };
  const can = {
    ...us,
    id: "b",
    country: "CAN",
    url: "https://example.com/b.json",
    international: true,
  };
  const pending = new Map(),
    downloads = [],
    workers = [];
  const scheduler = createSharedRegionalLayers({
    configs: [us, can],
    prefetchSource(url) {
      downloads.push(url);
      return new Promise((resolve) => pending.set(url, resolve));
    },
    connectSource(url, onError, cacheOnly) {
      assert.equal(cacheOnly, true);
      return { url, close() {} };
    },
    createWorker() {
      const w = {
        sent: [],
        postMessage(m) {
          this.sent.push(m);
        },
        terminate() {
          this.terminated = true;
        },
      };
      workers.push(w);
      return w;
    },
  });
  const update = (country, level = 5) =>
    scheduler.update(view, { enabled: true, level, focus: { country } });
  const resolve = async (url, result = { cached: true, cacheable: true }) => {
    pending.get(url)(result);
    await tick();
  };
  const message = (w, data) => w.onmessage({ data });
  return { scheduler, us, can, downloads, workers, update, resolve, message };
};
test("late source completion does not start an off-focus build; one worker serves both regions", async () => {
  const { scheduler, us, can, downloads, workers, update, resolve, message } =
    fixture();
  update("USA");
  await tick();
  update("CAN");
  await tick();
  assert.deepEqual(downloads, [us.url, can.url]);
  assert.equal(workers.length, 0);
  await resolve(us.url);
  update("CAN");
  assert.equal(workers.length, 0);
  await resolve(can.url);
  update("CAN");
  const w = workers[0],
    b = w.sent.at(-1);
  assert.equal(b.config.id, "b");
  update("USA");
  assert.equal(w.sent.at(-1).type, "cancel");
  assert.equal(workers.length, 1);
  message(w, { type: "cancelled", id: b.id });
  update("USA");
  const a = w.sent.at(-1);
  assert.equal(a.config.id, "a");
  assert.equal(downloads.length, 2);
  assert.equal(workers.length, 1);
  message(w, {
    type: "prepared",
    id: a.id,
    built: true,
    retained: true,
    cells: new Uint32Array(),
  });
  const geometryPacked = packLines({
    coordinates: [
      [
        [-96, 39],
        [-95, 39],
      ],
    ],
  });
  message(w, { type: "frame", id: a.id, level: a.level, geometryPacked });
  assert.equal(update("USA").length, 1);
  assert.equal(scheduler.cacheStats().processingWorkers, 0);
  scheduler.reset();
  assert.equal(w.terminated, true);
});
test("cache-only miss re-enters download state and ignores stale replies", async () => {
  const { scheduler, us, downloads, workers, update, resolve, message } =
    fixture();
  update("USA");
  await tick();
  await resolve(us.url);
  update("USA");
  const w = workers[0],
    a = w.sent.at(-1);
  message(w, { type: "missing", id: a.id });
  update("USA");
  await tick();
  assert.equal(downloads.length, 2);
  assert.equal(w.sent.length, 1);
  message(w, {
    type: "frame",
    id: a.id,
    level: a.level,
    geometryPacked: packLines({ coordinates: [] }),
  });
  assert.equal(update("USA").length, 0);
  scheduler.reset();
  await resolve(us.url);
  assert.ok(scheduler.status().every((s) => s.phase === "idle"));
});
