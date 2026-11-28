import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const topojson = require("topojson-client");
import { buildSphericalQuadstream, canonicalLonLat } from "./dist/index.js";
import { internalBoundaryMesh } from "./examples/globe/regional-geometry.mjs";

const file = "examples/globe/regional-data/ind-adm1-0029b03920a763b0.json";
const topology = JSON.parse(fs.readFileSync(file, "utf8"));
const object = Object.keys(topology.objects)[0];
const original = internalBoundaryMesh(
  topology,
  { object, includeExternal: true },
  topojson,
);
console.log("mesh lines", original.coordinates.length);
const cleanLine = (line) => {
  const result = [];
  for (const position of line) {
    const p = canonicalLonLat(position);
    const last = result.at(-1);
    if (!last || p[0] !== last[0] || p[1] !== last[1]) result.push(p);
  }
  return result;
};
const features = original.coordinates
  .map(cleanLine)
  .filter((coordinates) => coordinates.length >= 2)
  .map((coordinates, i) => ({
    type: "Feature",
    id: String(i),
    properties: {},
    geometry: { type: "LineString", coordinates },
  }));
let total = 0;
for (const f of features) total += f.geometry.coordinates.length;
console.log("features", features.length, "vertices", total);
for (const maxLevel of [20, 22, 24, 25, 26]) {
  try {
    const engine = await buildSphericalQuadstream(
      { type: "FeatureCollection", features },
      { maxLevel },
    );
    console.log(
      "maxLevel",
      maxLevel,
      "OK cells",
      engine.priorities.cells.length,
    );
  } catch (e) {
    console.log("maxLevel", maxLevel, "FAIL", String(e.message));
  }
}
