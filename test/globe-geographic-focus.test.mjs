import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { geoContains } from "d3";
import * as topojson from "topojson-client";
import {
  createGeographicFocus,
  createRegionNeighborhood,
  normalizeNeighborCount,
  focusedLayerEligible,
  createSubdivisionAvailability,
  createUnavailableSubdivisionCue,
  normalizeSubdivisionThresholds,
  subdivisionExitThreshold,
} from "../examples/globe/geographic-focus.mjs";
import {
  regionalConfig,
  createRegionalLayers,
  layerActive,
} from "../examples/globe/regional.mjs";
import { internalBoundaryMesh } from "../examples/globe/regional-geometry.mjs";

const view = (lon, lat, zoom) => ({
  rotation: [-lon, -lat, 0],
  scale: zoom * 100,
  initialScale: 100,
  width: 200,
  height: 200,
});
const load = async (file) =>
  JSON.parse(
    await readFile(new URL("../node_modules/" + file, import.meta.url), "utf8"),
  );
test("real atlas resolves US, Canada, Texas, California and ocean", async () => {
  const world = await load("visionscarto-world-atlas/world/50m.json");
  const states = await load("us-atlas/states-10m.json");
  const resolver = createGeographicFocus(geoContains);
  resolver.setCountries(
    topojson.feature(world, world.objects.countries).features,
  );
  resolver.setStates(topojson.feature(states, states.objects.states).features);
  assert.equal(resolver.resolve(view(-99, 31, 2)).country, undefined);
  assert.equal(resolver.resolve(view(-99, 31, 3)).country, "USA");
  assert.equal(resolver.resolve(view(-99, 31, 6)).state, "48");
  assert.equal(resolver.resolve(view(-120, 37, 6)).state, "06");
  assert.deepEqual(resolver.resolve(view(-100, 55, 8)), {
    country: "CAN",
    state: undefined,
  });
  assert.equal(resolver.resolve(view(-150, 0, 8)).country, undefined);
});
test("focused admission excludes unrelated workers and keeps scoped keys", () => {
  const workers = [];
  const configs = regionalConfig();
  configs.push({
    ...configs[0],
    id: "can-adm1",
    country: "CAN",
    international: true,
  });
  const scheduler = createRegionalLayers({
    configs,
    createWorker: () => {
      const worker = {
        messages: [],
        postMessage(m) {
          this.messages.push(m);
        },
        terminate() {
          this.terminated = true;
        },
      };
      workers.push(worker);
      return worker;
    },
  });
  const opts = { enabled: true, level: 5 };
  const active = () =>
    scheduler
      .status()
      .filter((x) => x.active)
      .map((x) => x.id);
  scheduler.update(view(-99, 31, 8), {
    ...opts,
    focus: { country: "USA", state: "48" },
  });
  assert.deepEqual(active(), ["us-states", "us-counties-48"]);
  assert.equal(workers.length, 2);
  assert.equal(workers[1].messages[0].config.stateId, "48");
  scheduler.update(view(-120, 37, 8), {
    ...opts,
    focus: { country: "USA", state: "06" },
  });
  assert.deepEqual(active(), ["us-states", "us-counties-06"]);
  assert.equal(workers[1].terminated, true);
  scheduler.update(view(-100, 50, 8), { ...opts, focus: { country: "CAN" } });
  assert.deepEqual(active(), ["can-adm1"]);
  assert.equal(workers[0].terminated, true);
  scheduler.update(view(-99, 31, 8), opts);
  assert.deepEqual(active(), ["us-states", "us-counties", "can-adm1"]);
  assert.equal(
    focusedLayerEligible({ country: "CAN", adminLevel: 2 }, { country: "CAN" }),
    false,
  );
  scheduler.reset();
});
test("scoped county mesh is a strict subset of nationwide county geometry", async () => {
  const topology = await load("us-atlas/counties-10m.json");
  const config = regionalConfig()[1];
  const all = internalBoundaryMesh(topology, config, topojson);
  const texas = internalBoundaryMesh(
    topology,
    { ...config, stateId: "48" },
    topojson,
  );
  assert.ok(texas.coordinates.length > 0);
  assert.ok(texas.coordinates.length < all.coordinates.length);
  for (const line of texas.coordinates)
    for (const [lon, lat] of line) {
      assert.ok(lon >= -107 && lon <= -93 && lat >= 25 && lat <= 37);
    }
});

test("focused Canada and Texas expose the correct missing parent", () => {
  const workers = [];
  const configs = regionalConfig();
  configs.push({
    ...configs[0],
    id: "can-adm1",
    country: "CAN",
    international: true,
  });
  const scheduler = createRegionalLayers({
    configs,
    createWorker: () => {
      const worker = {
        messages: [],
        postMessage(m) {
          this.messages.push(m);
        },
        terminate() {},
      };
      workers.push(worker);
      return worker;
    },
  });
  const opts = { enabled: true, level: 5 };
  scheduler.update(view(-100, 55, 8), { ...opts, focus: { country: "CAN" } });
  assert.deepEqual(scheduler.loadingParents(), [{ country: "CAN" }]);
  const canada = workers[0];
  const mesh = {
    type: "MultiLineString",
    coordinates: [
      [
        [-100, 55],
        [-99, 55],
      ],
    ],
  };
  canada.onmessage({ data: { type: "ready", original: mesh } });
  assert.deepEqual(scheduler.loadingParents(), [{ country: "CAN" }]);
  canada.onmessage({ data: { type: "frame", level: 8, geometry: mesh } });
  assert.deepEqual(scheduler.loadingParents(), []);
  assert.equal(
    scheduler.update(view(-100, 55, 8), { ...opts, focus: { country: "CAN" } })
      .length,
    1,
  );
  scheduler.update(view(-99, 31, 8), {
    ...opts,
    focus: { country: "USA", state: "48" },
  });
  assert.ok(
    scheduler
      .loadingParents()
      .some((p) => p.country === "USA" && p.stateId === "48"),
  );
  assert.ok(scheduler.loadingParents().every((p) => p.country !== "CAN"));
  scheduler.reset();
  assert.deepEqual(scheduler.loadingParents(), []);
});

test("country availability distinguishes missing coverage from an unknown catalog", () => {
  const availability = createSubdivisionAvailability();
  assert.equal(availability.status("USA"), "available");
  assert.equal(availability.status("CAN"), "unknown");
  assert.equal(availability.status(undefined), "unknown");
  availability.setCountries(["CAN"]);
  assert.equal(availability.status("CAN"), "available");
  assert.equal(availability.status("USA"), "available");
  assert.equal(availability.status("FRA"), "unavailable");
  assert.deepEqual([...availability.countries()].sort(), ["CAN", "USA"]);
  const disabled = createSubdivisionAvailability({
    internationalEnabled: false,
  });
  assert.equal(disabled.status("FRA"), "unknown");
});

test("unavailable cue lasts one second relative to focus and clears or restarts", () => {
  const availability = createSubdivisionAvailability();
  const cue = createUnavailableSubdivisionCue();
  const france = { country: "FRA" };
  assert.equal(cue.update(france, availability, 20), null);
  availability.setCountries(["CAN"]);
  assert.deepEqual(cue.update(france, availability, 1234), {
    country: "FRA",
    alpha: 0.03,
    pending: true,
  });
  assert.equal(cue.update(france, availability, 1733).alpha, 0.03);
  assert.equal(cue.update(france, availability, 1734).alpha, -0.03);
  assert.equal(cue.update(france, availability, 2233).pending, true);
  assert.deepEqual(cue.update(france, availability, 2234), {
    country: "FRA",
    alpha: -0.08,
    pending: false,
  });
  assert.equal(cue.update({ country: "CAN" }, availability, 3000), null);
  assert.equal(cue.update(france, availability, 3500).alpha, 0.03);
  assert.equal(cue.update(null, availability, 3600), null);
  assert.equal(
    cue.update({ country: "USA", state: "48" }, availability, 4000),
    null,
  );
  assert.equal(cue.update(france, availability, 5000, true).alpha, 0.045);
  assert.equal(cue.update(france, availability, 5500, true).alpha, 0.045);
  assert.deepEqual(cue.update(france, availability, 6000, true), {
    country: "FRA",
    alpha: -0.08,
    pending: false,
  });
});

test("subdivision threshold settings validate, round, and preserve ADM ordering", () => {
  assert.deepEqual(normalizeSubdivisionThresholds(), { adm1: 3, adm2: 6 });
  assert.deepEqual(normalizeSubdivisionThresholds(null), { adm1: 3, adm2: 6 });
  assert.deepEqual(normalizeSubdivisionThresholds({ adm1: 4.34, adm2: 8.76 }), {
    adm1: 4.3,
    adm2: 8.8,
  });
  assert.deepEqual(normalizeSubdivisionThresholds({ adm1: 22, adm2: 2 }), {
    adm1: 20,
    adm2: 20,
  });
  assert.deepEqual(normalizeSubdivisionThresholds({ adm1: -5, adm2: 100 }), {
    adm1: 1,
    adm2: 40,
  });
  assert.deepEqual(normalizeSubdivisionThresholds({ adm1: NaN, adm2: "9" }), {
    adm1: 3,
    adm2: 6,
  });
  assert.equal(subdivisionExitThreshold(3), 2.7);
  assert.equal(subdivisionExitThreshold(6), 5.4);
  assert.equal(subdivisionExitThreshold(4.3), 3.87);
});

test("focus and layer eligibility use identical custom activation and exit thresholds", async () => {
  const world = await load("visionscarto-world-atlas/world/50m.json");
  const states = await load("us-atlas/states-10m.json");
  const resolver = createGeographicFocus(geoContains);
  resolver.setCountries(
    topojson.feature(world, world.objects.countries).features,
  );
  resolver.setStates(topojson.feature(states, states.objects.states).features);
  const thresholds = { adm1: 4, adm2: 8 };
  const [adm1, adm2] = regionalConfig();
  let active1 = false,
    active2 = false;
  for (const [zoom, country, state] of [
    [3.9, undefined, undefined],
    [4, "USA", undefined],
    [7.9, "USA", undefined],
    [8, "USA", "48"],
    [7.2, "USA", "48"],
    [7.19, "USA", undefined],
    [3.6, "USA", undefined],
    [3.59, undefined, undefined],
  ]) {
    const v = view(-99, 31, zoom);
    const focus = resolver.resolve(v, thresholds);
    active1 = layerActive(adm1, v, active1, undefined, thresholds);
    active2 = layerActive(adm2, v, active2, undefined, thresholds);
    assert.equal(focus.country, country, "country at " + zoom);
    assert.equal(focus.state, state, "state at " + zoom);
    assert.equal(active1, Boolean(country), "ADM1 at " + zoom);
    assert.equal(active2, Boolean(state), "ADM2 at " + zoom);
  }
});

test("changing thresholds re-evaluates existing regional layer admission at the same zoom", () => {
  const scheduler = createRegionalLayers({
    configs: regionalConfig(),
    createWorker: () => ({ postMessage() {}, terminate() {} }),
  });
  const v = view(-99, 31, 5);
  const active = () =>
    scheduler
      .status()
      .filter((layer) => layer.active)
      .map((layer) => layer.id);
  const update = (thresholds) =>
    scheduler.update(v, { enabled: true, level: 5, thresholds });
  update({ adm1: 6, adm2: 9 });
  assert.deepEqual(active(), []);
  update({ adm1: 4, adm2: 9 });
  assert.deepEqual(active(), ["us-states"]);
  update({ adm1: 4, adm2: 5 });
  assert.deepEqual(active(), ["us-states", "us-counties"]);
  update({ adm1: 7, adm2: 9 });
  assert.deepEqual(active(), []);
  scheduler.reset();
});

test("neighborhood prioritizes borders, then spherical distance, and caps total", () => {
  const features = [
    { id: "A", point: [179, 0] },
    { id: "B", point: [160, 0] },
    { id: "C", point: [-179, 0] },
    { id: "D", point: [0, 0] },
  ];
  const select = createRegionNeighborhood(
    features,
    (f) => f.id,
    (f) => f.point,
    [[1], [0], [], []],
  );
  assert.deepEqual(select("A", 1), ["A"]);
  assert.deepEqual(select("A", 2), ["A", "B"]);
  assert.deepEqual(select("A", 5), ["A", "B", "C", "D"]);
  assert.deepEqual(select("A", 20, new Set(["C"])), ["A", "C"]);
  assert.deepEqual(select("A", 2), ["A", "B"]);
  assert.deepEqual(select(undefined, 5), []);
  assert.equal(normalizeNeighborCount(undefined), 5);
  assert.equal(normalizeNeighborCount(-4), 1);
  assert.equal(normalizeNeighborCount(21), 20);
  assert.equal(normalizeNeighborCount(4.6), 5);
  const many = Array.from({ length: 30 }, (_, i) => ({
    id: String(i),
    point: [i, 0],
  }));
  assert.equal(
    createRegionNeighborhood(
      many,
      (f) => f.id,
      (f) => f.point,
    )("0", 20).length,
    20,
  );
});

test("bounded focus admits only selected peers and retains the ADM1 parent", () => {
  const country = { country: "USA", countries: ["USA", "CAN"] };
  const states = { country: "USA", state: "48", states: ["48", "40"] };
  assert.equal(
    focusedLayerEligible({ country: "CAN", adminLevel: 1 }, country),
    true,
  );
  assert.equal(
    focusedLayerEligible({ country: "MEX", adminLevel: 1 }, country),
    false,
  );
  assert.equal(
    focusedLayerEligible({ country: "USA", adminLevel: 1 }, states),
    true,
  );
  assert.equal(
    focusedLayerEligible(
      { country: "USA", adminLevel: 2, stateId: "40" },
      states,
    ),
    true,
  );
  assert.equal(
    focusedLayerEligible(
      { country: "USA", adminLevel: 2, stateId: "06" },
      states,
    ),
    false,
  );
  assert.equal(
    focusedLayerEligible({ country: "USA", adminLevel: 2 }, states),
    false,
  );
  assert.equal(
    focusedLayerEligible({ country: "CAN", adminLevel: 1 }, states),
    false,
  );
});
