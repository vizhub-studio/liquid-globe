import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as topojson from "topojson-client";
import * as d3 from "d3";
import {
  CONTINENTS, continentForCountry, geographyTier, continentLevel,
  dissolveContinents, createContinentLayer, selectContinentFrame,
} from "../examples/globe/continents.mjs";
import { rawLevelForZoom, levelForZoom, createLatestGeometry } from "../examples/globe/lod.mjs";
import { createGlobeGeometry, vertexCount } from "../examples/globe/geometry.mjs";

function adjacent(second = "ESP") {
  return {
    type: "Topology",
    objects: { countries: { type: "GeometryCollection", geometries: [
      { type: "Polygon", id: "250", properties: { a3: "FRA" }, arcs: [[0, 1, 2]] },
      { type: "Polygon", id: "724", properties: { a3: second }, arcs: [[-2, 3]] },
    ] } },
    arcs: [
      [[0, 0], [0, 2], [2, 2]],
      [[2, 2], [2, 0]],
      [[2, 0], [0, 0]],
      [[2, 2], [4, 2], [4, 0], [2, 0]],
    ],
  };
}
const shared = (g) => g.coordinates.flat().some((r) =>
  r.some((p, i) => i && p[0] === 2 && r[i-1][0] === 2 &&
    Math.abs(p[1] - r[i-1][1]) === 2));

test("Natural Earth IDs, aliases, territories and whole-country conventions", () => {
  for (const res of ["50m", "110m"]) {
    for (const [code, expected] of Object.entries({
      USA: "North America", BRA: "South America", ZAF: "Africa",
      CHN: "Asia", FRA: "Europe", AUS: "Oceania", ATA: "Antarctica",
      RUS: "Europe", TUR: "Asia", KAZ: "Asia", KOS: "Europe",
      GRL: "North America", ATF: "Antarctica", PSX: "Asia",
    })) assert.equal(continentForCountry({properties: {a3: code}}, res), expected, code);
    assert.equal(continentForCountry({id: "076"}, res), "South America");
    assert.equal(continentForCountry({properties: {name: "Kosovo"}}, res), "Europe");
    assert.equal(continentForCountry({properties: {name: "Gaza"}}, res), "Asia");
    assert.equal(continentForCountry({id: -999, properties: {a3: "ZZZ"}}, res), undefined);
  }
  assert.equal(continentForCountry({properties: {a3: "FRA"}}, "custom"), undefined);
});

test("unclamped camera LOD, country calibration, exact hysteresis and pinned levels", () => {
  assert.equal(rawLevelForZoom(4, 0.25), 2);
  assert.equal(rawLevelForZoom(4, 2), 5);
  assert.equal(levelForZoom(4, 2), 5);
  assert.equal(levelForZoom(4, 0.25), 4.2); // custom-source country floor
  assert.equal(geographyTier(4.19), "continent");
  assert.equal(geographyTier(4.2), "country");
  assert.equal(geographyTier(4.1, "country"), "country");
  assert.equal(geographyTier(4.099, "country"), "continent");
  assert.equal(geographyTier(4.19, "continent"), "continent");
  assert.equal(geographyTier(4.2, "continent"), "country");
  assert.equal(geographyTier(4.15, "country", true), "continent");
  assert.equal(geographyTier(4.2, "continent", true), "country");
  assert.equal(continentLevel(-5), 0);
  assert.equal(continentLevel(2.26), 2.3);
  assert.equal(continentLevel(4.19), 4.2);
  assert.throws(() => geographyTier(NaN));
  assert.throws(() => continentLevel(Infinity));
  assert.throws(() => rawLevelForZoom(4, 0));
});

test("TopoJSON dissolves same-continent shared arcs without mutating source", () => {
  const topology = adjacent();
  const snapshot = JSON.stringify(topology);
  const fc = dissolveContinents(topology, "50m", topojson, d3);
  assert.equal(fc.features.length, 1);
  assert.equal(fc.features[0].id, "Europe");
  assert.equal(shared(fc.features[0].geometry), false);
  assert.ok(d3.geoContains(fc.features[0], [1, 1]));
  assert.ok(d3.geoContains(fc.features[0], [3, 1]));
  assert.equal(JSON.stringify(topology), snapshot);
});

test("shared arcs between continents remain on both polygons", () => {
  const fc = dissolveContinents(adjacent("DZA"), "50m", topojson, d3);
  assert.deepEqual(fc.features.map(f => f.id), ["Africa", "Europe"]);
  for (const f of fc.features) assert.equal(shared(f.geometry), true);
});

test("holes and disconnected islands survive the dissolve", () => {
  const t = {
    type: "Topology",
    objects: { countries: {type: "GeometryCollection", geometries: [
      {type: "MultiPolygon", properties: {a3: "FRA"}, arcs: [[[0], [1]], [[2]]]},
    ]}},
    arcs: [
      [[0,0],[0,6],[6,6],[6,0],[0,0]],
      [[2,2],[4,2],[4,4],[2,4],[2,2]],
      [[10,0],[10,1],[11,1],[11,0],[10,0]],
    ],
  };
  const f = dissolveContinents(t, "50m", topojson, d3).features[0];
  assert.equal(f.geometry.coordinates.length, 2);
  assert.ok(d3.geoContains(f, [1,1]));
  assert.ok(!d3.geoContains(f, [3,3]));
  assert.ok(d3.geoContains(f, [10.5,0.5]));
  assert.ok(!d3.geoContains(f, [8,0.5]));
});

test("dissolve removes collapsed rings without promoting a hole or mutating the topology", () => {
  const t = {
    type: "Topology",
    objects: { countries: {type: "GeometryCollection", geometries: [
      {type: "MultiPolygon", properties: {a3: "FRA"}, arcs: [[[0], [1]], [[2]]]},
    ]}},
    arcs: [
      [[0,0],[0,6],[6,6],[6,0],[0,0]],
      [[2,2],[2,2],[2,2],[2,2]],
      [[10,0],[10,0],[10,0],[10,0]],
    ],
  };
  const snapshot = JSON.stringify(t);
  const fc = dissolveContinents(t, "50m", topojson, d3);
  assert.equal(fc.features[0].geometry.coordinates.length, 1);
  assert.equal(fc.features[0].geometry.coordinates[0].length, 1);
  assert.ok(d3.geoContains(fc.features[0], [3,3]));
  assert.equal(JSON.stringify(t), snapshot);
  const bad = { level: 1, geojson: { type: "FeatureCollection", features: [
    { ...fc.features[0], geometry: { type: "MultiPolygon", coordinates: [
      ...fc.features[0].geometry.coordinates, [[[10,0],[10,0],[10,0],[10,0]]],
    ] } },
  ] } };
  assert.equal(selectContinentFrame(fc, bad, d3).geojson, fc);
  assert.equal(selectContinentFrame(fc, bad, d3).continentSourceFallback, true);
});

test("incomplete or unsupported source fails atomically rather than losing land", () => {
  const t = adjacent("ZZZ");
  delete t.objects.countries.geometries[1].id;
  assert.throws(() => dissolveContinents(t, "50m", topojson, d3), /Unmapped atlas countries/);
  assert.throws(() => dissolveContinents(adjacent(), "custom", topojson, d3), /Unmapped/);
  assert.throws(() => dissolveContinents({}, "50m", topojson, d3), /requires country TopoJSON/);
});

const turn = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((a,b) => {resolve=a;reject=b;});
  return {promise,resolve,reject};
};
function setup(source = adjacent()) {
  const init = deferred(), queries = [], changes = [];
  let closed = false, created = 0;
  const layer = createContinentLayer({
    source, resolution: "50m", topojson, d3,
    createClient: () => {
      created++;
      return {
        init: () => init.promise,
        query: (level) => {
          const q = {...deferred(),level};
          queries.push(q);
          return q.promise;
        },
        dispose: () => { closed = true; },
      };
    },
    createScheduler: createLatestGeometry,
    onChange: () => changes.push(layer.tier),
  });
  const resolve = (q, extras = {}) => q.resolve({
    level: q.level, geojson: layer.original, vertices: 10, sourceVertices: 20, ...extras,
  });
  return { layer, init, queries, changes, resolve, closed: () => closed, created: () => created };
}

test("prewarm, latest target, reversal and cached continent frames", async () => {
  const s = setup();
  assert.equal(s.layer.select(5), "country");
  await turn();
  s.init.resolve({});
  await turn();
  assert.deepEqual(s.queries.map(q=>q.level), [4.1]);
  s.layer.select(3.3);
  s.layer.select(3.1);
  s.layer.select(5);
  s.resolve(s.queries[0]);
  await turn();
  assert.equal(s.layer.tier, "country"); // late prewarm cannot select continent
  assert.deepEqual(s.queries.map(q=>q.level), [4.1, 3.1]);
  s.resolve(s.queries[1]);
  await turn();
  assert.equal(s.layer.tier, "country");
  s.layer.select(3.1);
  assert.equal(s.layer.tier, "continent");
  assert.equal(s.layer.frame.level, 3.1);
  s.layer.select(4.05);
  await turn();
  assert.equal(s.queries.length, 2); // 4.1 was cached
  assert.equal(s.layer.frame.level, 4.1);
  s.layer.dispose();
  assert.equal(s.closed(), true);
});

test("invalid coarse result uses complete dissolved source and disposal ignores late frames", async () => {
  const s = setup();
  s.layer.select(2);
  await turn();
  s.init.resolve({});
  await turn();
  s.resolve(s.queries[0], {invalidGroups: 1});
  await turn();
  assert.equal(s.layer.frame.continentSourceFallback, true);
  assert.equal(s.layer.frame.geojson, s.layer.original);
  s.layer.select(2.5);
  await turn();
  const n = s.changes.length;
  s.layer.dispose();
  s.resolve(s.queries[1]);
  await turn();
  assert.equal(s.changes.length, n);
  assert.equal(s.closed(), true);
});

test("build or classification failure returns to the country tier", async () => {
  const s = setup();
  s.layer.select(2);
  await turn();
  s.init.reject(new Error("worker failed"));
  await turn();
  assert.equal(s.layer.tier, "country");
  assert.match(s.layer.error, /worker failed/);
  assert.equal(s.layer.select(2), "country");
  s.layer.dispose();
  const invalid = adjacent("ZZZ");
  delete invalid.objects.countries.geometries[1].id;
  const t = setup(invalid);
  t.layer.select(2);
  await turn();
  assert.match(t.layer.error, /Unmapped/);
  assert.equal(t.created(), 0);
  assert.equal(t.layer.tier, "country");
  t.layer.dispose();
});

for (const resolution of ["110m", "50m"]) {
  test("real " + resolution + " atlas: complete classification, dissolve, spherical coverage", async () => {
    const source = JSON.parse(await readFile(new URL(
      "../node_modules/visionscarto-world-atlas/world/" + resolution + ".json",
      import.meta.url), "utf8"));
    const countries = source.objects.countries.geometries;
    const missing = countries.filter(g => !continentForCountry(g, resolution));
    assert.deepEqual(missing.map(g => [g.id, g.properties]), []);
    const fc = dissolveContinents(source, resolution, topojson, d3);
    assert.deepEqual(fc.features.map(f => f.id), CONTINENTS);
    const land = topojson.merge(source, countries);
    assert.ok(Math.abs(d3.geoArea(land) - d3.geoArea(fc)) < d3.geoArea(land) * 0.005);
    assert.ok(vertexCount(fc) < vertexCount(topojson.feature(source, source.objects.countries)));
    for (let lon = -179.7; lon < 180; lon += 15.1)
      for (let lat = -87.3; lat < 90; lat += 10.3)
        assert.equal(d3.geoContains(fc, [lon,lat]), d3.geoContains(land, [lon,lat]),
          resolution + " " + lon + "," + lat);
    const engine = createGlobeGeometry(fc, d3);
    let prior = 0;
    for (const level of [0, 1, 2, 3, 4.1, 4.2, 19]) {
      const f = engine.query(level);
      assert.equal(f.geojson.features.length, CONTINENTS.length);
      const published = selectContinentFrame(fc, f, d3);
      const visible = published.geojson;
      assert.ok(vertexCount(visible) > 0);
      if (!published.continentSourceFallback) {
        assert.ok(f.vertices >= prior, resolution + " LOD " + level);
        prior = f.vertices;
      }
      for (const feature of visible.features) {
        const polygons = feature.geometry.type === "Polygon"
          ? [feature.geometry.coordinates] : feature.geometry.coordinates;
        assert.ok(polygons.length, resolution + " " + feature.id + " LOD " + level);
        for (const polygon of polygons)
          for (const ring of polygon) {
            assert.deepEqual(ring[0], ring.at(-1));
            assert.ok(new Set(ring.slice(0,-1).map(String)).size >= 3,
              resolution + " " + feature.id + " LOD " + level);
          }
      }
    }
  });
}
