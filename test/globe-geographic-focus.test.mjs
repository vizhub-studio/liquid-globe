import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { geoContains } from "d3";
import * as topojson from "topojson-client";
import { createGeographicFocus, focusedLayerEligible } from "../examples/globe/geographic-focus.mjs";
import { regionalConfig, createRegionalLayers } from "../examples/globe/regional.mjs";
import { internalBoundaryMesh } from "../examples/globe/regional-geometry.mjs";

const view = (lon, lat, zoom) => ({
  rotation: [-lon, -lat, 0], scale: zoom * 100, initialScale: 100, width: 200, height: 200,
});
const load = async (file) => JSON.parse(await readFile(new URL("../node_modules/" + file, import.meta.url), "utf8"));
test("real atlas resolves US, Canada, Texas, California and ocean", async () => {
  const world = await load("visionscarto-world-atlas/world/50m.json");
  const states = await load("us-atlas/states-10m.json");
  const resolver = createGeographicFocus(geoContains);
  resolver.setCountries(topojson.feature(world, world.objects.countries).features);
  resolver.setStates(topojson.feature(states, states.objects.states).features);
  assert.equal(resolver.resolve(view(-99, 31, 2)).country, undefined);
  assert.equal(resolver.resolve(view(-99, 31, 3)).country, "USA");
  assert.equal(resolver.resolve(view(-99, 31, 6)).state, "48");
  assert.equal(resolver.resolve(view(-120, 37, 6)).state, "06");
  assert.deepEqual(resolver.resolve(view(-100, 55, 8)), { country: "CAN", state: undefined });
  assert.equal(resolver.resolve(view(-150, 0, 8)).country, undefined);
});
test("focused admission excludes unrelated workers and keeps scoped keys", () => {
  const workers = [];
  const configs = regionalConfig();
  configs.push({ ...configs[0], id: "can-adm1", country: "CAN", international: true });
  const scheduler = createRegionalLayers({ configs, createWorker: () => {
    const worker = { messages: [], postMessage(m) { this.messages.push(m); }, terminate() { this.terminated = true; } };
    workers.push(worker);
    return worker;
  } });
  const opts = { enabled: true, level: 5 };
  const active = () => scheduler.status().filter((x) => x.active).map((x) => x.id);
  scheduler.update(view(-99, 31, 8), { ...opts, focus: { country: "USA", state: "48" } });
  assert.deepEqual(active(), ["us-states", "us-counties-48"]);
  assert.equal(workers.length, 2);
  assert.equal(workers[1].messages[0].config.stateId, "48");
  scheduler.update(view(-120, 37, 8), { ...opts, focus: { country: "USA", state: "06" } });
  assert.deepEqual(active(), ["us-states", "us-counties-06"]);
  assert.equal(workers[1].terminated, true);
  scheduler.update(view(-100, 50, 8), { ...opts, focus: { country: "CAN" } });
  assert.deepEqual(active(), ["can-adm1"]);
  assert.equal(workers[0].terminated, true);
  scheduler.update(view(-99, 31, 8), opts);
  assert.deepEqual(active(), ["us-states", "us-counties", "can-adm1"]);
  assert.equal(focusedLayerEligible({country: "CAN", adminLevel: 2}, {country: "CAN"}), false);
  scheduler.reset();
});
test("scoped county mesh is a strict subset of nationwide county geometry", async () => {
  const topology = await load("us-atlas/counties-10m.json");
  const config = regionalConfig()[1];
  const all = internalBoundaryMesh(topology, config, topojson);
  const texas = internalBoundaryMesh(topology, { ...config, stateId: "48" }, topojson);
  assert.ok(texas.coordinates.length > 0);
  assert.ok(texas.coordinates.length < all.coordinates.length);
  for (const line of texas.coordinates) for (const [lon, lat] of line) {
    assert.ok(lon >= -107 && lon <= -93 && lat >= 25 && lat <= 37);
  }
});


test("focused Canada and Texas expose the correct missing parent", () => {
  const workers = [];
  const configs = regionalConfig();
  configs.push({ ...configs[0], id: "can-adm1", country: "CAN", international: true });
  const scheduler = createRegionalLayers({ configs, createWorker: () => {
    const worker = { messages: [], postMessage(m) { this.messages.push(m); }, terminate() {} };
    workers.push(worker);
    return worker;
  } });
  const opts = { enabled: true, level: 5 };
  scheduler.update(view(-100, 55, 8), { ...opts, focus: { country: "CAN" } });
  assert.deepEqual(scheduler.loadingParents(), [{ country: "CAN" }]);
  const canada = workers[0];
  const mesh = { type: "MultiLineString", coordinates: [[[-100, 55], [-99, 55]]] };
  canada.onmessage({ data: { type: "ready", original: mesh } });
  assert.deepEqual(scheduler.loadingParents(), [{ country: "CAN" }]);
  canada.onmessage({ data: { type: "frame", level: 8, geometry: mesh } });
  assert.deepEqual(scheduler.loadingParents(), []);
  assert.equal(scheduler.update(view(-100, 55, 8), { ...opts, focus: { country: "CAN" } }).length, 1);
  scheduler.update(view(-99, 31, 8), { ...opts, focus: { country: "USA", state: "48" } });
  assert.ok(scheduler.loadingParents().some((p) => p.country === "USA" && p.stateId === "48"));
  assert.ok(scheduler.loadingParents().every((p) => p.country !== "CAN"));
  scheduler.reset();
  assert.deepEqual(scheduler.loadingParents(), []);
});
