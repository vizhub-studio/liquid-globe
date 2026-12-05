import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as topojson from "topojson-client";
import * as d3 from "d3";
import {
  CONTINENTS, continentForCountry, geographyTier, continentLevel,
  dissolveContinents, createContinentLayer, selectContinentFrame,
  dissolveLand, selectLandFrame, createGeographyLayer, landLevel, LAND_MIN_ZOOM,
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

test("three-tier hysteresis, exact pins and direct camera jumps", () => {
  assert.equal(rawLevelForZoom(4, LAND_MIN_ZOOM), 0);
  assert.equal(geographyTier(1.99), "land");
  assert.equal(geographyTier(2), "continent");
  assert.equal(geographyTier(1.9, "continent"), "continent");
  assert.equal(geographyTier(1.899, "continent"), "land");
  assert.equal(geographyTier(1.99, "land"), "land");
  assert.equal(geographyTier(2, "land"), "continent");
  assert.equal(geographyTier(1.9, "country", true), "land");
  assert.equal(geographyTier(0, "country"), "land");
  assert.equal(geographyTier(5, "land"), "country");
  assert.equal(geographyTier(4.15, "land"), "continent");
  assert.equal(landLevel(1.96), 2);
  assert.equal(landLevel(-5), 0);
  assert.equal(landLevel(4), 2);
  assert.throws(() => landLevel(NaN));
});

test("land union removes cross-continent arcs and requires no classifications", () => {
  const source = adjacent("ZZZ");
  delete source.objects.countries.geometries[1].id;
  const before = JSON.stringify(source);
  const land = dissolveLand(source, topojson, d3);
  assert.equal(land.features.length, 1);
  const f = land.features[0];
  assert.equal(f.id, "land");
  assert.equal(shared(f.geometry), false);
  assert.equal(f.geometry.coordinates.length, 1);
  assert.ok(d3.geoContains(f, [1,1]));
  assert.ok(d3.geoContains(f, [3,1]));
  assert.ok(!d3.geoContains(f, [6,1]));
  assert.equal(JSON.stringify(source), before);
  assert.throws(() => dissolveLand({}, topojson, d3), /requires country TopoJSON/);
});

test("land validation preserves major disconnected components and holes", () => {
  const source = {
    type: "Topology", objects: { countries: { type: "GeometryCollection", geometries: [
      {type: "MultiPolygon", arcs: [[[0],[1]],[[2]],[[3]]]},
    ]}}, arcs: [
      [[0,0],[0,20],[20,20],[20,0],[0,0]],
      [[3,3],[6,3],[6,6],[3,6],[3,3]],
      [[40,0],[40,10],[50,10],[50,0],[40,0]],
      [[70,0],[70,1],[71,1],[71,0],[70,0]],
    ],
  };
  const original = dissolveLand(source, topojson, d3);
  const feature = original.features[0];
  assert.equal(feature.geometry.coordinates.length, 3);
  assert.ok(!d3.geoContains(feature, [4,4]));
  assert.ok(d3.geoContains(feature, [45,5]));
  const result = coordinates => ({ level: 1, geojson: { ...original, features: [
    {...feature, geometry: {...feature.geometry, coordinates}},
  ]}});
  const polygons = feature.geometry.coordinates;
  const big = polygons.filter(coordinates => d3.geoArea({type:"Polygon",coordinates}) > 0.01);
  const valid = result(big);
  assert.equal(selectLandFrame(original, valid, d3), valid);
  const bad = result(big.filter(coordinates => !d3.geoContains({type:"Polygon",coordinates}, [45,5])));
  assert.equal(selectLandFrame(original, bad, d3).landSourceFallback, true);
  assert.equal(selectLandFrame(original, bad, d3).geojson, original);
});

function geographySetup(source = adjacent()) {
  const clients = [], changes = [];
  const layer = createGeographyLayer({
    source, resolution: "50m", topojson, d3, createScheduler: createLatestGeometry,
    createClient: () => {
      const client = { init: deferred(), queries: [], closed: false };
      clients.push(client);
      return {
        init: original => { client.original = original; return client.init.promise; },
        query: level => {
          const q = { ...deferred(), level };
          client.queries.push(q);
          return q.promise;
        },
        dispose: () => { client.closed = true; },
      };
    },
    onChange: () => changes.push(layer.tier),
  });
  const resolve = (client, q) => q.resolve({level: q.level, geojson: client.original,
    vertices: 10, sourceVertices: 20});
  return {layer, clients, changes, resolve};
}

test("land source, independent cached frames, reversal and teardown", async () => {
  const {layer, clients, changes, resolve} = geographySetup();
  layer.select(3);
  await turn();
  const continent = clients[0];
  continent.init.resolve({});
  await turn();
  resolve(continent, continent.queries[0]);
  await turn();
  assert.equal(layer.renderedTier(), "continent");
  layer.select(1);
  await turn();
  const land = clients[1];
  assert.equal(layer.renderedTier(true), "land");
  assert.equal(layer.renderedTier(), "land"); // valid original while preparing
  land.init.resolve({});
  await turn();
  const q = land.queries[0];
  layer.select(5);
  resolve(land, q);
  await turn();
  assert.equal(layer.renderedTier(), "country");
  layer.select(1);
  assert.equal(layer.renderedTier(), "land");
  assert.equal(layer.frameFor("land").level, 1);
  assert.equal(land.queries.length, 1);
  layer.select(0.5);
  await turn();
  const n = changes.length;
  layer.dispose();
  resolve(land, land.queries[1]);
  await turn();
  assert.equal(changes.length, n);
  assert.ok(clients.every(client => client.closed));
});

test("classification and land worker failures are isolated", async () => {
  const source = adjacent("ZZZ");
  delete source.objects.countries.geometries[1].id;
  const {layer, clients} = geographySetup(source);
  layer.select(1);
  await turn();
  assert.match(layer.continentError, /Unmapped/);
  assert.equal(clients.length, 1);
  clients[0].init.reject(new Error("land worker failed"));
  await turn();
  assert.equal(layer.tier, "land");
  assert.equal(layer.renderedTier(), "land");
  assert.match(layer.landError, /land worker failed/);
  assert.equal(layer.frameFor("land").landSourceFallback, true);
  layer.select(0.5);
  assert.equal(layer.frameFor("land").level, 0.5);
  layer.select(3);
  assert.equal(layer.tier, "country");
  layer.dispose();
});

for (const resolution of ["110m", "50m"]) {
  test("real " + resolution + " land union and progressive reconstruction", async () => {
    const source = JSON.parse(await readFile(new URL(
      "../node_modules/visionscarto-world-atlas/world/" + resolution + ".json",
      import.meta.url), "utf8"));
    const original = dissolveLand(source, topojson, d3);
    const continents = dissolveContinents(source, resolution, topojson, d3);
    assert.ok(vertexCount(original) < vertexCount(continents));
    assert.ok(Math.abs(d3.geoArea(original) - d3.geoArea(continents)) < d3.geoArea(original) * 0.005);
    for (const point of [[15,10],[90,50],[-100,40],[-60,-15],[135,-25],[0,-85]])
      assert.ok(d3.geoContains(original, point), resolution + " " + point);
    for (const point of [[-140,0],[-30,0],[0,-55]])
      assert.ok(!d3.geoContains(original, point), resolution + " " + point);
    const engine = createGlobeGeometry(original, d3);
    for (const level of [0, 1, 2]) {
      const result = engine.query(level);
      const visible = selectLandFrame(original, result, d3).geojson;
      assert.equal(visible.features[0].id, "land");
      assert.ok(vertexCount(visible) > 0);
      for (const point of [[15,10],[90,50],[-100,40],[-60,-15],[135,-25],[0,-85]])
        assert.ok(d3.geoContains(visible, point) || visible === original,
          resolution + " LOD " + level + " " + point);
    }
  });
}
