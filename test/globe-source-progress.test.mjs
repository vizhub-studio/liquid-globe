import test from "node:test";
import assert from "node:assert/strict";
import { createGeometryCache } from "../examples/globe/geometry-cache.mjs";
import { createSourceClient } from "../examples/globe/source-client.mjs";
import { createSharedRegionalLayers } from "../examples/globe/shared-regional.mjs";
import { regionalConfig } from "../examples/globe/regional.mjs";

const TEXT = '{"type":"Topology"}'; // 19 bytes
const bytes = new TextEncoder().encode(TEXT);
const streamed = (contentLength, split = 7) => ({
  ok: true,
  headers: { get: (name) => (name === "content-length" ? contentLength : null) },
  body: {
    getReader() {
      const chunks = [bytes.slice(0, split), bytes.slice(split)];
      return { read: async () => ({ done: !chunks.length, value: chunks.shift() }) };
    },
  },
  text: async () => {
    throw new Error("text() must not be used when streaming");
  },
});

test("geometry cache streams the body and reports loaded and total bytes", async () => {
  const cache = createGeometryCache({
    baseUrl: "https://example.com/",
    fetcher: async () => streamed("19"),
  });
  const seen = [];
  const result = await cache.load("./a.json", (p) => seen.push(p));
  assert.deepEqual(result.data, { type: "Topology" });
  assert.equal(result.bytes, 19);
  assert.deepEqual(seen, [
    { loaded: 7, total: 19 },
    { loaded: 19, total: 19 },
  ]);
  cache.dispose();
});

test("progress drops the total once decoded bytes overshoot Content-Length", async () => {
  const cache = createGeometryCache({
    baseUrl: "https://example.com/",
    fetcher: async () => streamed("10"),
  });
  const seen = [];
  await cache.load("./a.json", (p) => seen.push(p));
  assert.deepEqual(seen, [{ loaded: 7, total: 10 }, { loaded: 19 }]);
  cache.dispose();
});

test("a missing Content-Length gives bytes-only progress", async () => {
  const cache = createGeometryCache({
    baseUrl: "https://example.com/",
    fetcher: async () => streamed(null),
  });
  const seen = [];
  await cache.load("./a.json", (p) => seen.push(p));
  assert.deepEqual(seen, [{ loaded: 7 }, { loaded: 19 }]);
  cache.dispose();
});

test("callers that join an in-flight download receive progress too", async () => {
  const cache = createGeometryCache({
    baseUrl: "https://example.com/",
    fetcher: async () => streamed("19"),
  });
  const first = [],
    second = [];
  const a = cache.load("./a.json", (p) => first.push(p));
  const b = cache.load("./a.json", (p) => second.push(p));
  assert.equal(a, b);
  await a;
  assert.equal(first.at(-1).loaded, 19);
  assert.equal(second.at(-1).loaded, 19);
  cache.dispose();
});

test("without a progress listener the body is read with text()", async () => {
  const cache = createGeometryCache({
    baseUrl: "https://example.com/",
    fetcher: async () => ({
      ok: true,
      body: {
        getReader() {
          throw new Error("stream must not be read");
        },
      },
      text: async () => TEXT,
    }),
  });
  assert.deepEqual((await cache.load("./a.json")).data, { type: "Topology" });
  cache.dispose();
});

test("source client routes worker progress to the requesting prefetch", async () => {
  const worker = {
    sent: [],
    postMessage(m) {
      this.sent.push(m);
    },
    terminate() {},
  };
  const client = createSourceClient(worker, "https://example.com/");
  const seen = [];
  const done = client.prefetch("./a.json", (p) => seen.push(p));
  const { id } = worker.sent[0];
  worker.onmessage({ data: { type: "progress", id, progress: { loaded: 5 } } });
  worker.onmessage({
    data: { type: "progress", id: id + 99, progress: { loaded: 1 } },
  });
  worker.onmessage({ data: { id, result: { bytes: 5 } } });
  assert.deepEqual(await done, { bytes: 5 });
  assert.deepEqual(seen, [{ loaded: 5 }]);
  // Late progress for a finished request is ignored.
  worker.onmessage({ data: { type: "progress", id, progress: { loaded: 6 } } });
  assert.equal(seen.length, 1);
});

test("regional layers expose download progress without a scene redraw", async () => {
  const view = {
    rotation: [96, -39, 0],
    scale: 800,
    initialScale: 100,
    width: 200,
    height: 200,
    translation: [100, 100],
  };
  const us = {
    ...regionalConfig({ counties: false })[0],
    id: "a",
    country: "USA",
    url: "https://example.com/a.json",
  };
  let report, finish, changes = 0, progressCalls = 0;
  const scheduler = createSharedRegionalLayers({
    configs: [us],
    prefetchSource(url, onProgress) {
      report = onProgress;
      return new Promise((resolve) => (finish = resolve));
    },
    connectSource: () => ({ close() {} }),
    createWorker: () => ({ postMessage() {}, terminate() {} }),
    onChange: () => changes++,
    onProgress: () => progressCalls++,
  });
  scheduler.update(view, {
    enabled: true,
    level: 5,
    focus: { country: "USA" },
  });
  await new Promise((resolve) => setImmediate(resolve));
  const row = () => scheduler.status().find((s) => s.id === "a");
  assert.equal(row().phase, "downloading");
  const before = changes;
  report({ loaded: 1, total: 2 });
  assert.deepEqual(row().downloadProgress, { loaded: 1, total: 2 });
  assert.equal(progressCalls, 1);
  assert.equal(changes, before);
  finish({ cached: true, cacheable: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(row().downloadProgress, undefined);
  assert.equal(row().phase, "downloaded");
  scheduler.reset();
});
