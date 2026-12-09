import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as d3 from "d3";
import * as topojson from "topojson-client";
import { createAtlasSession, createAtlasUpgrade } from "../examples/globe/atlas-session.mjs";
import { prepareAtlasMetadata, resolveAtlasInit } from "../examples/globe/atlas-worker.mjs";
import { MIN_AUTO_LEVEL } from "../examples/globe/lod.mjs";

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const view = (raw, original = false) => ({ raw, original, pinned: false,
  level: Math.max(MIN_AUTO_LEVEL, raw) });
function harness() {
  let queued, starts = 0, disposed = 0, changed = 0, selected;
  const build = deferred();
  const candidate = {
    initialized: build.promise, ready: false, usable: false,
    dispose() { disposed++; },
    select(v, previous) { selected = [v, previous]; },
    promotionError() { return this.problem; },
    canPromote() { return this.usable; },
  };
  const upgrade = createAtlasUpgrade({
    queue(fn) { queued = fn; return 1; },
    cancel() { queued = undefined; },
    start() { starts++; return candidate; },
    changed() { changed++; },
  });
  return { upgrade, candidate, build, fire: () => queued?.(),
    stats: () => ({ starts, disposed, changed, selected }), queued: () => queued };
}

test("upgrade starts once, on the next frame after the first interactive draw", async () => {
  const h = harness(), u = h.upgrade;
  u.reset(true);
  assert.equal(h.stats().starts, 0);
  u.painted(); u.painted();
  assert.equal(u.phase, "queued");
  assert.equal(h.stats().starts, 0);
  h.fire();
  assert.equal(u.phase, "preparing");
  assert.equal(h.stats().starts, 1);
  assert.equal(u.promote(view(1), "land"), undefined);
  h.candidate.ready = true;
  h.build.resolve();
  await tick();
  assert.equal(u.promote(view(3), "continent"), undefined);
  assert.deepEqual(h.stats().selected, [view(3), "continent"]);
  h.candidate.usable = true;
  assert.equal(u.promote(view(5), "country"), h.candidate);
  assert.equal(u.phase, "promoted");
  u.painted();
  assert.ok(u.fullMs >= u.firstMs);
  assert.equal(h.stats().disposed, 0); // caller owns promoted session
  assert.equal(h.stats().starts, 1);
});

test("manual selection before queued startup and during preparation invalidates late results", async () => {
  const h = harness(), u = h.upgrade;
  u.reset(true); u.painted();
  const stale = h.queued();
  u.reset(false);
  stale();
  assert.equal(h.stats().starts, 0);
  u.painted();
  assert.equal(u.phase, "fixed");
  u.reset(true); u.painted(); h.fire();
  u.reset(false);
  assert.equal(h.stats().disposed, 1);
  h.candidate.ready = h.candidate.usable = true;
  h.build.resolve(); await tick();
  assert.equal(u.promote(view(5)), undefined);
  assert.equal(u.phase, "fixed");
});

test("network, preprocessing, and current tier failure are nonblocking", async () => {
  const h = harness(), u = h.upgrade;
  u.reset(true); u.painted(); h.fire();
  h.build.reject(new Error("network unavailable")); await tick();
  assert.equal(u.phase, "failed");
  assert.match(u.error, /network/);
  assert.equal(h.stats().disposed, 1);
  assert.equal(u.promote(view(5)), undefined);
  const k = harness();
  k.upgrade.reset(true); k.upgrade.painted(); k.fire();
  k.candidate.ready = true;
  k.candidate.problem = "land union failed";
  assert.equal(k.upgrade.promote(view(1), "land"), undefined);
  assert.equal(k.upgrade.phase, "failed");
  assert.equal(k.stats().disposed, 1);
});

const topology = {
  type: "Topology",
  objects: { countries: { type: "GeometryCollection", geometries: [
    { type: "Polygon", id: "250", properties: { a3: "FRA" }, arcs: [[0]] },
  ] } },
  arcs: [[[0, 0], [0, 2], [2, 2], [2, 0], [0, 0]]],
};
const prepared = prepareAtlasMetadata(topology, "50m", topojson, d3);
const country = topojson.feature(topology, topology.objects.countries);
function fakeSession({ prewarm = false, block = false } = {}) {
  const workers = [], wait = deferred();
  const session = createAtlasSession({
    resolution: "50m", d3, prewarm, connectAtlas: () => ({}),
    createClient: () => {
      let original;
      const worker = {
        closed: false, queries: [],
        async initAtlas() {
          if (block) await wait.promise;
          original = country;
          return { original, bytes: 123, ...prepared };
        },
        async init(source) { original = source; return { original }; },
        async query(level) {
          worker.queries.push(level);
          return { level, seq: worker.queries.length, geojson: original, vertices: 5,
            sourceVertices: 5 };
        },
        dispose() { worker.closed = true; },
      };
      workers.push(worker);
      return worker;
    },
  });
  return { session, workers, wait };
}

test("candidate only initializes needed tier, then transfers ownership without reinitialization", async () => {
  const { session, workers } = fakeSession();
  await session.initialized;
  assert.equal(session.bytes, 123);
  assert.equal(workers.length, 1);
  session.select(view(5), "country");
  await tick();
  assert.ok(session.canPromote(view(5)));
  assert.equal(workers.length, 1);
  session.select(view(3), "continent");
  await tick();
  assert.ok(session.canPromote(view(3)));
  assert.equal(workers.length, 2);
  session.select(view(1), "land");
  await tick();
  assert.ok(session.canPromote(view(1)));
  assert.equal(workers.length, 3);
  session.select(view(4.15), "country");
  assert.equal(session.geography.requestedTier, "country"); // preserve hysteresis
  session.dispose();
  assert.ok(workers.every(w => w.closed));
  assert.equal(session.canPromote(view(5)), false);
});

test("disposing an initializing session stops publication", async () => {
  const { session, workers, wait } = fakeSession({ block: true });
  await tick();
  session.dispose();
  wait.resolve();
  await assert.rejects(session.initialized, { name: "AbortError" });
  assert.ok(workers.every(w => w.closed));
  assert.equal(session.ready, false);
});

test("MessageChannel handoff preserves source bytes and worker-side prepared metadata", async () => {
  const { port1, port2 } = new MessageChannel();
  const resolved = resolveAtlasInit({ port: port2, resolution: "50m" }, topojson, d3);
  port1.postMessage({ result: { data: topology, bytes: 123 } });
  port1.close();
  const result = await resolved;
  assert.equal(result.bytes, 123);
  assert.deepEqual(result.source, topology);
  assert.deepEqual(result.adjacency, [[]]);
  assert.equal(result.prepared.land.features[0].id, "land");
  assert.equal(result.prepared.continent.features[0].id, "Europe");
});
for (const resolution of ["110m", "50m"]) {
  test("worker metadata matches real " + resolution + " atlas", async () => {
    const source = JSON.parse(await readFile(new URL(
      "../node_modules/visionscarto-world-atlas/world/" + resolution + ".json",
      import.meta.url), "utf8"));
    const { prepared: result, adjacency } = prepareAtlasMetadata(source, resolution, topojson, d3);
    assert.equal(result.landError, undefined);
    assert.equal(result.continentError, undefined);
    assert.equal(result.land.features[0].id, "land");
    assert.equal(result.continent.features.length, 7);
    assert.equal(adjacency.length, source.objects.countries.geometries.length);
  });
}
