import "../../node_modules/topojson-client/dist/topojson-client.min.js";
import { buildSphericalQuadstreamAsync, canonicalLonLat } from "../../dist/index.js";
import { internalBoundaryMesh } from "./regional-geometry.mjs";

import { createRegionalFrameCache } from "./geometry-cache.mjs";
import {
  packLines,
  unpackLines,
  lineTransfers,
  packCells,
} from "./regional-wire.mjs";
import { receiveSource } from "./source-client.mjs";

let original, engine;
const frames = createRegionalFrameCache();
const cleanLine = (line) => {
  const result = [];
  for (const position of line) {
    const p = canonicalLonLat(position);
    const last = result.at(-1);
    if (!last || p[0] !== last[0] || p[1] !== last[1]) result.push(p);
  }
  return result;
};
function sendFrame({ level, geometry }) {
  const geometryPacked = packLines(geometry);
  self.postMessage(
    { type: "frame", level, geometryPacked },
    lineTransfers(geometryPacked),
  );
}
self.onmessage = async ({ data }) => {
  try {
    if (data.type === "init") {
      frames.clear();
      engine = undefined;
      if (data.originalPacked) original = unpackLines(data.originalPacked);
      else if (data.original) original = data.original;
      else {
        let topology = data.sourcePort
          ? await receiveSource(data.sourcePort)
          : data.topology;
        if (!topology) {
          const response = await fetch(data.config.url);
          if (!response.ok)
            throw new Error("Regional atlas HTTP " + response.status);
          topology = await response.json();
        }
        original = internalBoundaryMesh(topology, data.config, self.topojson);
      }
      const features = original.coordinates
        .map(cleanLine)
        .filter((coordinates) => coordinates.length >= 2)
        .map((coordinates, i) => ({
          type: "Feature",
          id: String(i),
          properties: {},
          geometry: { type: "LineString", coordinates },
        }));
      engine = await buildSphericalQuadstreamAsync(
        { type: "FeatureCollection", features },
        { maxLevel: 20 },
      );
      const cells = packCells(engine.priorities.cells);
      const originalPacked = packLines(original);
      self.postMessage({ type: "ready", originalPacked, cells }, [
        ...lineTransfers(originalPacked),
        cells.buffer,
      ]);
    } else if (data.type === "query") {
      const cached = frames.get(data.level);
      if (cached) {
        sendFrame(cached);
        return;
      }
      if (!engine) throw new Error("Regional Quadstream engine unavailable");
      const frame = await engine.queryAsync({ level: data.level });
      if (!frame.valid)
        throw new Error("Invalid simplified regional boundaries");
      const result = {
        type: "frame",
        level: data.level,
        geometry: {
          type: "MultiLineString",
          coordinates: frame.geojson.features.map(
            (f) => f.geometry.coordinates,
          ),
        },
      };
      frames.set(data.level, result);
      sendFrame(result);
    }
  } catch (error) {
    self.postMessage({ error: String(error.message ?? error) });
  }
};
