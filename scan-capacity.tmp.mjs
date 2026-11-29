import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const topojson = require("topojson-client");
import { buildSphericalQuadstream, canonicalLonLat } from "./dist/index.js";
import { internalBoundaryMesh } from "./examples/globe/regional-geometry.mjs";

const catalog = JSON.parse(
  fs.readFileSync("examples/globe/regional-data/catalog.json", "utf8"),
);
const cleanLine = (line) => {
  const result = [];
  for (const position of line) {
    const p = canonicalLonLat(position);
    const last = result.at(-1);
    if (!last || p[0] !== last[0] || p[1] !== last[1]) result.push(p);
  }
  return result;
};
const results = [];
for (const r of catalog.records) {
  const path = "examples/globe/regional-data/" + r.file;
  const size = fs.statSync(path).size;
  if (size > 20e6) {
    results.push([r.id, size, "SKIP-large"]);
    continue;
  }
  const topology = JSON.parse(fs.readFileSync(path, "utf8"));
  try {
    const original = internalBoundaryMesh(
      topology,
      { object: r.object, includeExternal: true },
      topojson,
    );
    const features = original.coordinates
      .map(cleanLine)
      .filter((c) => c.length >= 2)
      .map((coordinates, i) => ({
        type: "Feature",
        id: String(i),
        properties: {},
        geometry: { type: "LineString", coordinates },
      }));
    let status = "ok20";
    try {
      await buildSphericalQuadstream(
        { type: "FeatureCollection", features },
        { maxLevel: 20 },
      );
    } catch (e) {
      status = "FAIL20:" + e.message;
      try {
        await buildSphericalQuadstream(
          { type: "FeatureCollection", features },
          { maxLevel: 25 },
        );
        status += "|ok25";
      } catch (e2) {
        status += "|FAIL25:" + e2.message;
      }
    }
    results.push([r.id, size, status]);
    console.log("DONE", r.id, size, status);
  } catch (e) {
    results.push([r.id, size, "ERR:" + e.message]);
    console.log("DONE", r.id, size, "ERR:" + e.message);
  }
}
for (const [id, size, status] of results)
  console.log(id.padEnd(12), String(size).padStart(9), status);
console.log(
  "fails:",
  results
    .filter(([, , s]) => s.includes("FAIL"))
    .map(([id]) => id)
    .join(", "),
);
