import { orthographicViewCone } from "./cull.mjs";
import { focusedLayerEligible } from "./geographic-focus.mjs";
import { layerActive, regionalQuadtreeColor } from "./regional.mjs";
import { improvesLod } from "./lod.mjs";
import { unpackLines, unpackCells } from "./regional-wire.mjs";
import {
  createWeightedCache,
  estimateGeometryBytes,
  MiB,
} from "./geometry-cache.mjs";

const datasetKey = (c) =>
  JSON.stringify([
    c.url,
    c.object,
    Boolean(c.autoObject),
    Boolean(c.includeExternal),
    Boolean(c.sameState),
    c.stateId ?? null,
  ]);

// The camera owns eligibility. Completion callbacks only request a new camera update.
// `onProgress` is for progress-only changes (download bytes, build stages) that
// need no scene redraw; it defaults to `onChange` for callers that don't care.
export function createSharedRegionalLayers({
  configs,
  createWorker,
  prefetchSource,
  connectSource,
  onChange = () => {},
  onProgress = onChange,
  maxPreparedBytes = 256 * MiB,
}) {
  const layers = configs.map((config) => ({
    config,
    phase: "idle",
    active: false,
  }));
  const frames = createWeightedCache(maxPreparedBytes);
  const prepared = new Set();
  let worker,
    job,
    serial = 0,
    generation = 0,
    builds = 0,
    preparedHits = 0,
    cancellations = 0,
    workerEvictions = 0;
  let registry = { entries: 0, bytes: 0, evictions: 0 },
    maxSliceMs = 0,
    maxMeshMs = 0,
    maxCancellationMs = 0;
  const key = (layer) => datasetKey(layer.config);
  const fail = (layer, error) => {
    layer.phase = "error";
    layer.error = String(error);
  };
  function prefetch(layer) {
    if (layer.download || layer.phase === "error") return;
    const token = generation;
    layer.phase = "downloading";
    layer.download = true;
    Promise.resolve()
      .then(() =>
        prefetchSource(layer.config.url, (progress) => {
          if (token !== generation) return;
          layer.downloadProgress = progress;
          onProgress();
        }),
      )
      .then(
        (result) => {
          if (token !== generation) return;
          layer.download = false;
          layer.downloadProgress = undefined;
          // Oversized sources stay usable through a transient reservation in
          // the source worker even though they cannot be LRU-retained.
          if (result.cacheable === false && !result.reserved)
            fail(layer, "Regional source exceeds the source cache budget");
          else {
            layer.sourceReady = Boolean(result.cached || result.reserved);
            layer.phase = layer.sourceReady ? "downloaded" : "idle";
          }
          onChange();
        },
        (error) => {
          if (token !== generation) return;
          layer.download = false;
          layer.downloadProgress = undefined;
          fail(layer, error);
          onChange();
        },
      );
  }
  function ensureWorker() {
    if (worker) return worker;
    const current = createWorker();
    worker = current;
    current.onmessage = ({ data }) => {
      if (worker !== current) return;
      if (data.registry) registry = data.registry;
      if (data.metrics) {
        maxSliceMs = Math.max(maxSliceMs, data.metrics.maxSliceMs ?? 0);
        maxMeshMs = Math.max(maxMeshMs, data.metrics.meshMs ?? 0);
      }
      if (data.type === "evicted") {
        prepared.delete(data.key);
        workerEvictions++;
        return;
      }
      if (!job || data.id !== job.id) return;
      const { layer } = job;
      if (data.type === "prepared") {
        if (data.retained) prepared.add(key(layer));
        if (data.built) builds++;
        else preparedHits++;
        if (data.cells && !job.cancelled) job.cells = unpackCells(data.cells);
        layer.phase = "reconstructing";
        onChange();
        return;
      }
      if (data.type === "progress") {
        layer.progress = data.progress;
        onProgress();
        return;
      }
      const { cancelled, cells, cancelAt } = job;
      if (cancelAt !== undefined)
        maxCancellationMs = Math.max(
          maxCancellationMs,
          performance.now() - cancelAt,
        );
      layer.progress = undefined;
      job = undefined;
      if (data.type === "missing") {
        prepared.delete(key(layer));
        layer.sourceReady = false;
        layer.phase = "idle";
      } else if (data.type === "cancelled" || cancelled) {
        layer.phase = layer.frame
          ? "ready"
          : layer.sourceReady
            ? "downloaded"
            : "idle";
      } else if (data.error) fail(layer, data.error);
      else if (data.type === "frame") {
        if (
          layer.active &&
          improvesLod(data.level, layer.rendered, layer.target)
        ) {
          layer.rendered = data.level;
          layer.frame = unpackLines(data.geometryPacked);
          if (cells) layer.quadtree = cells;
          else if (data.cells) layer.quadtree = unpackCells(data.cells);
        }
        layer.phase = "ready";
      }
      onChange();
    };
    current.onerror = (event) => {
      if (worker !== current) return;
      if (job) fail(job.layer, event.message || "Regional worker failed");
      job = undefined;
      prepared.clear();
      registry = { entries: 0, bytes: 0, evictions: 0 };
      worker = undefined;
      current.terminate();
      onChange();
    };
    return current;
  }
  function start(layer) {
    const id = ++serial,
      k = key(layer),
      transfers = [];
    let port;
    try {
      const current = ensureWorker();
      const hit = prepared.has(k);
      if (!hit) {
        port = connectSource(
          layer.config.url,
          () => {
            // The source port reports its own errors; a fatal source-worker
            // failure must also wake the scheduler.
            if (job?.id !== id) return;
            current.terminate();
            worker = undefined;
            job = undefined;
            prepared.clear();
            fail(layer, "Source worker failed");
            onChange();
          },
          true,
        );
        transfers.push(port);
      }
      job = { id, layer, cancelled: false };
      layer.phase = hit ? "reconstructing" : "preparing";
      current.postMessage(
        {
          type: "run",
          id,
          key: k,
          config: layer.config,
          level: layer.target,
          needCells: !layer.quadtree,
          sourcePort: port,
        },
        transfers,
      );
    } catch (error) {
      port?.close();
      job = undefined;
      fail(layer, error);
      onChange();
    }
  }
  function parkFrame(layer) {
    if (!layer.frame) {
      layer.quadtree = undefined;
      return;
    }
    frames.set(
      key(layer),
      {
        frame: layer.frame,
        quadtree: layer.quadtree,
        rendered: layer.rendered,
      },
      estimateGeometryBytes(layer.frame) + (layer.quadtree?.length ?? 0) * 64,
    );
    layer.frame = layer.quadtree = layer.rendered = undefined;
  }
  function reset() {
    generation++;
    worker?.terminate();
    worker = job = undefined;
    prepared.clear();
    frames.clear();
    registry = { entries: 0, bytes: 0, evictions: 0 };
    for (const layer of layers)
      Object.assign(layer, {
        active: false,
        phase: "idle",
        frame: undefined,
        quadtree: undefined,
        rendered: undefined,
        error: undefined,
        sourceReady: false,
        download: false,
        downloadProgress: undefined,
        progress: undefined,
      });
  }
  return {
    reset,
    addConfigs(configs) {
      for (const config of configs)
        if (!layers.some((layer) => layer.config.id === config.id))
          layers.push({ config, active: false, phase: "idle" });
      onChange();
    },
    cacheStats: () => ({
      ...frames.stats(),
      registry,
      builds,
      preparedHits,
      cancellations,
      workerEvictions,
      maxSliceMs,
      maxMeshMs,
      maxCancellationMs,
      activeWorkers: worker ? 1 : 0,
      warmWorkers: 0,
      processingWorkers: job ? 1 : 0,
      downloadingLayers: layers.filter((l) => l.download).length,
      eligibleLayers: layers.filter((l) => l.active).length,
      queuedLayers: layers.filter(
        (l) =>
          l.active &&
          l !== job?.layer &&
          l.phase !== "error" &&
          l.target !== l.rendered,
      ).length,
      renderedLayers: layers.filter((l) => l.active && l.frame).length,
      failedLayers: layers.filter((l) => l.active && l.phase === "error")
        .length,
    }),
    loadingParents() {
      const parents = new Map();
      for (const l of layers) {
        if (!l.active || l.phase === "error" || l.frame) continue;
        const { country, stateId } = l.config;
        if (country)
          parents.set(country + ":" + (stateId ?? ""), {
            country,
            ...(stateId ? { stateId } : {}),
          });
      }
      return [...parents.values()];
    },
    status: () =>
      layers.map(
        ({
          config,
          active,
          phase,
          error,
          rendered,
          progress,
          downloadProgress,
        }) => ({
          id: config.id,
          active,
          phase,
          error,
          rendered,
          progress,
          downloadProgress,
          warm: !active && prepared.has(datasetKey(config)),
        }),
      ),
    update(state, { enabled, level, focus = null, thresholds }) {
      if (enabled && focus?.country === "USA" && focus.state) {
        const template = layers.find(
          (l) => l.config.id === "us-counties",
        )?.config;
        const id = "us-counties-" + focus.state;
        if (template && !layers.some((l) => l.config.id === id))
          layers.push({
            config: { ...template, id, stateId: focus.state },
            active: false,
            phase: "idle",
          });
      }
      const cone = orthographicViewCone(state);
      const distance = (l) =>
        Math.min(
          ...l.config.caps.map((c) =>
            Math.acos(
              Math.max(
                -1,
                Math.min(1, c.cx * cone.vx + c.cy * cone.vy + c.cz * cone.vz),
              ),
            ),
          ),
        );
      for (const l of layers) {
        const wasActive = l.active;
        l.active =
          enabled &&
          focusedLayerEligible(l.config, focus) &&
          layerActive(l.config, state, wasActive, cone, thresholds);
        l.target =
          Math.round(Math.max(0, Math.min(19, level + l.config.offset)) * 10) /
          10;
        if (!l.active) {
          parkFrame(l);
          if (l.phase === "error") {
            l.phase = "idle";
            l.error = undefined;
            l.sourceReady = false;
          }
          continue;
        }
        if (!l.frame) {
          const saved = frames.get(key(l));
          if (saved) {
            frames.delete(key(l));
            Object.assign(l, saved);
          }
        }
        if (l.target !== l.rendered && !l.sourceReady && !prepared.has(key(l)))
          prefetch(l);
      }
      if (job && !job.layer.active && !job.cancelled) {
        job.cancelled = true;
        job.cancelAt = performance.now();
        cancellations++;
        worker.postMessage({ type: "cancel", id: job.id });
      }
      if (!job) {
        const candidates = layers.filter(
          (l) =>
            l.active &&
            l.phase !== "error" &&
            l.target !== l.rendered &&
            (l.sourceReady || prepared.has(key(l))),
        );
        candidates.sort(
          (a, b) =>
            distance(a) - distance(b) || a.config.enter - b.config.enter,
        );
        if (candidates.length) start(candidates[0]);
      }
      return layers
        .filter((l) => l.active && l.frame)
        .sort((a, b) => b.config.enter - a.config.enter)
        .map((l) => ({
          geometry: l.frame,
          color: l.config.color,
          width: l.config.width,
          quadtree: l.quadtree,
          quadtreeLevel: l.rendered,
          quadtreeColor: regionalQuadtreeColor(l.config.id),
        }));
    },
  };
}
