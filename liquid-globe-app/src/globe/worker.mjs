import * as d3 from "d3";
import * as topojson from "topojson-client";
import {
  createGlobeGeometryAsync,
  decodeCountries,
} from "../../../examples/globe/geometry.mjs";
import { packGeometry } from "../../../examples/globe/wire.mjs";
import { resolveAtlasInit } from "../../../examples/globe/atlas-worker.mjs";
import { selectContinentFrame, selectLandFrame } from "../../../examples/globe/continents.mjs";
let engine, rollupOriginal, rollupKind;
let queue = [];
let running = false;
const channel = new MessageChannel();
const waiters = [];
channel.port1.onmessage = () => {
  const resolve = waiters.shift();
  if (resolve) resolve();
};
const yieldTurn = () =>
  new Promise((resolve) => {
    waiters.push(resolve);
    channel.port2.postMessage(null);
  });
async function respond(m, work) {
  try {
    const payload = await work();
    const transfer =
      payload.coords && payload.meta
        ? [payload.coords.buffer, payload.meta.buffer]
        : undefined;
    if (transfer) self.postMessage({ id: m.id, ...payload }, transfer);
    else self.postMessage({ id: m.id, ...payload });
  } catch (e) {
    self.postMessage({ id: m.id, error: String(e.message ?? e) });
  }
}
// The main-thread scheduler coalesces LOD targets before sending them.
// Process admitted queries serially to completion, including the minimap.
async function drain() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const m = queue.shift();
      if (m.type === "init")
        await respond(m, async () => {
          const { source, ...metadata } = await resolveAtlasInit(m, topojson, d3);
          const original = decodeCountries(source, topojson);
          rollupKind = m.kind;
          rollupOriginal = rollupKind ? original : undefined;
          let lastStage,
            lastProgress = -Infinity;
          engine = await createGlobeGeometryAsync(original, d3, {
            yieldTurn,
            onProgress: (progress) => {
              const now = performance.now();
              if (progress.stage !== lastStage || now - lastProgress >= 80) {
                lastStage = progress.stage;
                lastProgress = now;
                self.postMessage({ id: m.id, type: "progress", progress });
              }
            },
          });
          return {
            original,
            ...metadata,
            quadtree: engine.quadtree,
            sourceVertices: engine.sourceVertices,
            buildMs: engine.buildMs,
            unavailable: engine.unavailable,
            reasons: engine.reasons,
          };
        });
      else
        await respond(m, async () => {
          if (!engine) throw new Error("Geometry worker not initialized");
          let frame = await engine.queryInterruptible(m.level, { yieldTurn });
          if (rollupKind === "land" || rollupKind === "continent") {
            frame = rollupKind === "land"
              ? selectLandFrame(rollupOriginal, frame, d3)
              : selectContinentFrame(rollupOriginal, frame, d3);
            frame = { ...frame, rollupValidated: true };
          }
          const { geojson, ...rest } = frame;
          const { coords, meta } = packGeometry(geojson);
          return { frame: { ...rest, seq: m.id }, coords, meta };
        });
    }
  } finally {
    running = false;
  }
}
self.onmessage = ({ data }) => {
  queue.push(data);
  void drain();
};
