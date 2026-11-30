import {
  buildSphericalLiquidGlobe,
  canonicalLonLat,
} from "../../dist/index.js";
import { internalBoundaryMeshAsync } from "./regional-geometry.mjs";
import { geoPacksObject } from "./geopacks.mjs";
import { createRegionalFrameCache, MiB } from "./geometry-cache.mjs";
import { packLines, lineTransfers, packCells } from "./regional-wire.mjs";
import { receiveSource } from "./source-client.mjs";

// Real administrative datasets contain vertices closer than the default
// level-19 cell width. Each collision pushes a vertex to a deeper level; once
// the requested maxLevel is exhausted the priority builder fails explicitly.
// Let the library reuse the built topology and grow the resolution instead of
// dropping the whole region.
export function buildRegionalLiquidGlobe(features, options = {}) {
  return buildSphericalLiquidGlobe(
    { type: "FeatureCollection", features },
    { ...options, escalateCapacity: true },
  );
}

export function installSharedRegionalWorker(topojson) {
  const registry = new Map();
  const budget = 256 * MiB;
  let bytes = 0,
    evictions = 0,
    peakBytes = 0,
    active;
  const stats = () => ({ entries: registry.size, bytes, evictions, peakBytes });
  const yieldTurn = () => new Promise((resolve) => setTimeout(resolve, 0));
  function retain(key, entry) {
    if (entry.weight > budget) return false;
    while (bytes + entry.weight > budget && registry.size) {
      const oldest = registry.keys().next().value;
      bytes -= registry.get(oldest).weight;
      registry.delete(oldest);
      evictions++;
      self.postMessage({ type: "evicted", key: oldest, registry: stats() });
    }
    registry.set(key, entry);
    bytes += entry.weight;
    peakBytes = Math.max(peakBytes, bytes);
    return true;
  }
  async function run(m) {
    const controller = new AbortController();
    const { signal } = controller;
    active = { id: m.id, controller };
    let maxSliceMs = 0,
      meshMs = 0,
      lastProgress = -Infinity,
      lastStage;
    const onSlice = (ms) => {
      maxSliceMs = Math.max(maxSliceMs, ms);
    };
    const onProgress = (progress) => {
      const now = performance.now();
      if (progress.stage !== lastStage || now - lastProgress >= 100) {
        lastStage = progress.stage;
        lastProgress = now;
        self.postMessage({ type: "progress", id: m.id, progress });
      }
    };
    const metrics = () => ({ maxSliceMs, meshMs });
    try {
      let entry = registry.get(m.key);
      let built = false,
        retained = Boolean(entry);
      if (entry) {
        registry.delete(m.key);
        registry.set(m.key, entry);
        m.sourcePort?.close();
      } else {
        if (!m.sourcePort) throw new Error("REGIONAL_SOURCE_CACHE_MISS");
        const topology = await receiveSource(m.sourcePort);
        await yieldTurn();
        signal.throwIfAborted();
        const config = m.config.autoObject
          ? { ...m.config, object: geoPacksObject(topology) }
          : m.config;
        onProgress({ stage: "Extract regional boundaries" });
        const meshStart = performance.now();
        const original = await internalBoundaryMeshAsync(
          topology,
          config,
          topojson,
          { signal, yieldTurn },
        );
        meshMs = performance.now() - meshStart;
        signal.throwIfAborted();
        const features = [];
        let slice = performance.now();
        for (const line of original.coordinates) {
          const coordinates = [];
          for (const position of line) {
            const p = canonicalLonLat(position),
              last = coordinates.at(-1);
            if (!last || p[0] !== last[0] || p[1] !== last[1])
              coordinates.push(p);
            if (performance.now() - slice >= 4) {
              await yieldTurn();
              signal.throwIfAborted();
              slice = performance.now();
            }
          }
          if (coordinates.length >= 2)
            features.push({
              type: "Feature",
              id: String(features.length),
              properties: {},
              geometry: { type: "LineString", coordinates },
            });
        }
        const engine = await buildRegionalLiquidGlobe(features, {
          signal,
          yieldTurn,
          onSlice,
          onProgress,
        });
        signal.throwIfAborted();
        // Approximate hierarchy weight plus a conservative reservation for its
        // bounded reconstructed frame cache; not a measured heap cap.
        const weight =
          engine.topology.vertices.length * 256 +
          engine.topology.arcs.length * 128 +
          engine.topology.features.length * 128 +
          16 * MiB;
        entry = { engine, frames: createRegionalFrameCache(), weight };
        retained = retain(m.key, entry);
        built = true;
      }
      signal.throwIfAborted();
      const cells = m.needCells
        ? packCells(entry.engine.priorities.cells)
        : undefined;
      self.postMessage(
        {
          type: "prepared",
          id: m.id,
          built,
          retained,
          cells,
          registry: stats(),
          metrics: metrics(),
        },
        cells ? [cells.buffer] : [],
      );
      let frame = entry.frames.get(m.level);
      if (!frame) {
        const selected = await entry.engine.query({
          level: m.level,
          signal,
          yieldTurn,
          sliceMs: 4,
          onSlice,
        });
        signal.throwIfAborted();
        if (!selected?.valid)
          throw new Error("Invalid simplified regional boundaries");
        frame = {
          level: m.level,
          geometry: {
            type: "MultiLineString",
            coordinates: selected.geojson.features.map(
              (f) => f.geometry.coordinates,
            ),
          },
        };
        entry.frames.set(m.level, frame);
      }
      signal.throwIfAborted();
      const geometryPacked = packLines(frame.geometry);
      self.postMessage(
        {
          type: "frame",
          id: m.id,
          level: m.level,
          geometryPacked,
          registry: stats(),
          metrics: metrics(),
        },
        lineTransfers(geometryPacked),
      );
    } catch (error) {
      self.postMessage(
        signal.aborted
          ? { type: "cancelled", id: m.id, metrics: metrics() }
          : String(error.message) === "REGIONAL_SOURCE_CACHE_MISS"
            ? { type: "missing", id: m.id }
            : { id: m.id, error: String(error.message ?? error) },
      );
    } finally {
      m.sourcePort?.close();
      active = undefined;
    }
  }
  self.onmessage = ({ data }) => {
    if (data.type === "cancel") {
      if (active?.id === data.id) active.controller.abort();
    } else if (data.type === "run") {
      if (active) {
        data.sourcePort?.close();
        self.postMessage({ id: data.id, error: "Regional worker busy" });
      } else void run(data);
    }
  };
}
