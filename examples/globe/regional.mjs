import { isCapVisible, lonLatToVec, orthographicViewCone } from "./cull.mjs";
import {
  focusedLayerEligible,
  subdivisionExitThreshold,
} from "./geographic-focus.mjs";
import { improvesLod } from "./lod.mjs";
import {
  copyLines,
  lineTransfers,
  unpackLines,
  unpackCells,
} from "./regional-wire.mjs";
import {
  createWeightedCache,
  estimateGeometryBytes,
  MiB,
} from "./geometry-cache.mjs";

// Stable by dataset identity; reserve pure yellow for the world tree.
// Fixed bright hues with sRGB relative luminance near 0.78 (above the old cyan).
const regionalQuadtreePalette = [
  "#ffdddd",
  "#ffdfc7",
  "#ffe38d",
  "#95ff00",
  "#82ff82",
  "#69ffb4",
  "#00fefe",
  "#c9e9ff",
  "#dee4fe",
  "#ecdfff",
  "#ffd9ff",
  "#ffdbed",
];
export function regionalQuadtreeColor(id) {
  let hash = 0;
  for (const char of id)
    hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return regionalQuadtreePalette[hash % regionalQuadtreePalette.length];
}

const cap = (lon, lat, radius) => {
  const [cx, cy, cz] = lonLatToVec(lon, lat);
  return { cx, cy, cz, radiusRad: (radius * Math.PI) / 180 };
};
// Conservative activation envelopes, not a clipping boundary.
const usCaps = [
  cap(-96, 39, 31),
  cap(-155, 61, 32),
  cap(-157, 20, 25),
  cap(-66, 18, 5),
  cap(145, 15, 5),
  cap(-170, -14, 5),
];

export function regionalConfig({ counties = true, catalog = [] } = {}) {
  const states = {
    id: "us-states",
    country: "USA",
    adminLevel: 1,
    url: "../../node_modules/us-atlas/states-10m.json",
    object: "states",
    caps: usCaps,
    enter: 3,
    exit: 2.7,
    includeExternal: true,
    offset: 3,
    color: "#aca4ee",
    width: 0.65,
  };
  const us = counties
    ? [
        states,
        {
          ...states,
          id: "us-counties",
          adminLevel: 2,
          url: "../../node_modules/us-atlas/counties-10m.json",
          object: "counties",
          sameState: true,
          includeExternal: false,
          enter: 6,
          exit: 5.4,
          color: "#766fae",
          width: 0.35,
        },
      ]
    : [states];
  return [
    ...us,
    ...catalog
      .filter((r) => counties || r.level === "ADM1")
      .map((r) => ({
        id: r.id,
        country: r.iso,
        adminLevel: r.level === "ADM1" ? 1 : 2,
        url: new URL("./regional-data/" + r.file, import.meta.url).href,
        object: r.object,
        caps: r.caps,
        enter: r.level === "ADM1" ? 3 : 6,
        exit: r.level === "ADM1" ? 2.7 : 5.4,
        offset: 3,
        color: r.level === "ADM1" ? "#aca4ee" : "#766fae",
        width: r.level === "ADM1" ? 0.65 : 0.35,
        international: true,
      })),
  ].sort((a, b) => a.enter - b.enter);
}

export async function loadRegionalCatalog(fetcher = globalThis.fetch) {
  const response = await fetcher(
    new URL("./regional-data/catalog.json", import.meta.url),
  );
  if (!response.ok) throw new Error("Regional catalog HTTP " + response.status);
  const catalog = await response.json();
  if (catalog.version !== "gb80" || !Array.isArray(catalog.records))
    throw new Error("Unsupported regional catalog");
  const ids = new Set();
  for (const r of catalog.records) {
    if (
      !/^[A-Z]{3}$/.test(r.iso) ||
      r.iso === "USA" ||
      !["ADM1", "ADM2"].includes(r.level) ||
      r.id !== r.iso.toLowerCase() + "-" + r.level.toLowerCase() ||
      ids.has(r.id) ||
      !/^[a-z]{3}-adm[12]-[a-f0-9]{16}\.json$/.test(r.file) ||
      !r.file.startsWith(r.id + "-") ||
      typeof r.object !== "string" ||
      !Array.isArray(r.caps) ||
      !r.caps.length ||
      !r.caps.every(
        (c) =>
          [c.cx, c.cy, c.cz, c.radiusRad].every(Number.isFinite) &&
          Math.abs(Math.hypot(c.cx, c.cy, c.cz) - 1) < 1e-6 &&
          c.radiusRad >= 0 &&
          c.radiusRad <= Math.PI,
      )
    )
      throw new Error("Invalid regional catalog entry");
    ids.add(r.id);
  }
  return catalog.records;
}

export function layerActive(
  config,
  state,
  active,
  cone = orthographicViewCone(state),
  thresholds,
) {
  if (!(state.initialScale > 0)) return false;
  return (
    state.scale / state.initialScale >=
      (thresholds && (config.adminLevel === 1 || config.adminLevel === 2)
        ? active
          ? subdivisionExitThreshold(
              config.adminLevel === 1 ? thresholds.adm1 : thresholds.adm2,
            )
          : config.adminLevel === 1
            ? thresholds.adm1
            : thresholds.adm2
        : active
          ? config.exit
          : config.enter) && config.caps.some((c) => isCapVisible(c, cone))
  );
}

// One worker per dataset; one outstanding query per worker. Cache the last
// frame across activation changes; never draw a late response offscreen.
export function createRegionalLayers({
  configs,
  createWorker,
  onChange = () => {},
  maxInternationalWorkers = 6,
  maxWarmInternationalWorkers = 6,
  maxPreparedBytes = 256 * MiB,
  connectSource,
}) {
  if (!Number.isInteger(maxInternationalWorkers) || maxInternationalWorkers < 1)
    throw new Error("Invalid worker limit");
  if (
    !Number.isInteger(maxWarmInternationalWorkers) ||
    maxWarmInternationalWorkers < 0
  )
    throw new Error("Invalid warm worker limit");
  const prepared = createWeightedCache(maxPreparedBytes);
  let clock = 0,
    builds = 0,
    preparedHits = 0,
    workerEvictions = 0;
  const key = (layer) =>
    JSON.stringify([
      layer.config.url,
      layer.config.object,
      Boolean(layer.config.autoObject),
      Boolean(layer.config.includeExternal),
      Boolean(layer.config.sameState),
      layer.config.stateId ?? null,
    ]);
  const layers = configs.map((config) => ({
    config,
    active: false,
    phase: "idle",
  }));
  function fail(layer, error) {
    layer.worker?.terminate();
    layer.worker = null;
    layer.busy = false;
    layer.phase = "error";
    layer.error = String(error);
    onChange();
  }
  function query(layer) {
    if (
      !layer.active ||
      layer.busy ||
      !layer.worker ||
      layer.phase === "loading" ||
      !layer.original ||
      layer.target === layer.rendered
    )
      return;
    layer.busy = true;
    try {
      layer.worker.postMessage({ type: "query", level: layer.target });
    } catch (error) {
      fail(layer, error);
    }
  }
  function start(layer) {
    try {
      const worker = createWorker();
      layer.worker = worker;
      layer.phase = "loading";
      worker.onmessage = ({ data }) => {
        if (layer.worker !== worker) return;
        if (data.error) {
          fail(layer, data.error);
          return;
        }
        if (data.type === "ready") {
          layer.original = data.originalPacked ?? data.original;
          if (data.warning) {
            fail(layer, data.warning);
            return;
          }
          layer.phase = "ready";
          layer.quadtree = data.cells
            ? unpackCells(data.cells)
            : (data.quadtree ?? []);
          builds++;
        } else if (data.type === "frame") {
          layer.busy = false;
          if (data.warning || (!data.geometry && !data.geometryPacked)) {
            fail(layer, data.warning ?? "Missing validated regional geometry");
            return;
          }
          if (improvesLod(data.level, layer.rendered, layer.target)) {
            layer.rendered = data.level;
            layer.frame = data.geometryPacked
              ? unpackLines(data.geometryPacked)
              : data.geometry;
            layer.phase = "ready";
          }
        }
        query(layer);
        onChange();
      };
      worker.onerror = (event) => {
        if (layer.worker === worker)
          fail(layer, event.message || "Regional worker failed");
      };
      const cached = layer.original ? layer : restore(layer);
      const send = (data, transfers = []) => {
        worker.postMessage(
          { type: "init", config: layer.config, ...data },
          transfers,
        );
      };
      if (cached?.original?.coords) {
        const originalPacked = copyLines(cached.original);
        send({ originalPacked }, lineTransfers(originalPacked));
      } else if (cached?.original) send({ original: cached.original });
      else if (connectSource) {
        const sourcePort = connectSource(layer.config.url, (error) => {
          if (layer.worker === worker) fail(layer, error);
        });
        try {
          send({ sourcePort }, [sourcePort]);
        } catch (error) {
          sourcePort.close();
          throw error;
        }
      } else send({});
    } catch (error) {
      fail(layer, error);
    }
  }
  function restore(layer) {
    const cached = prepared.get(key(layer));
    if (cached) {
      preparedHits++;
      prepared.delete(key(layer));
      Object.assign(layer, cached);
    }
    return cached;
  }
  // Yield the worker slot without dropping visible validated geometry.
  function park(layer) {
    if (layer.worker) workerEvictions++;
    layer.worker?.terminate();
    layer.worker = null;
    layer.busy = false;
    layer.phase = "idle";
  }
  function release(layer, retain = false) {
    if (retain && layer.original) {
      prepared.set(
        key(layer),
        {
          original: layer.original,
          frame: layer.frame,
          rendered: layer.rendered,
          quadtree: layer.quadtree,
        },
        (layer.original.coords
          ? layer.original.coords.byteLength + layer.original.offsets.byteLength
          : estimateGeometryBytes(layer.original)) +
          estimateGeometryBytes(layer.frame) +
          (layer.quadtree?.length ?? 0) * 64,
      );
    }
    if (retain && layer.worker) workerEvictions++;
    layer.worker?.terminate();
    Object.assign(layer, {
      active: false,
      phase: "idle",
      worker: null,
      original: null,
      frame: null,
      quadtree: null,
      busy: false,
      target: undefined,
      rendered: undefined,
      error: undefined,
      warning: undefined,
    });
  }
  function reset() {
    for (const layer of layers) release(layer);
    prepared.clear();
  }
  return {
    addConfigs(configs) {
      for (const config of configs)
        if (!layers.some((layer) => layer.config.id === config.id))
          layers.push({ config, active: false, phase: "idle" });
      layers.sort((a, b) => a.config.enter - b.config.enter);
      onChange();
    },
    reset,
    cacheStats: () => ({
      ...prepared.stats(),
      preparedHits,
      builds,
      workerEvictions,
      warmWorkers: layers.filter((layer) => !layer.active && layer.worker)
        .length,
      activeWorkers: layers.filter((layer) => layer.active && layer.worker)
        .length,
      processingWorkers: layers.filter(
        (layer) => layer.worker && (layer.busy || layer.phase === "loading"),
      ).length,
      eligibleLayers: layers.filter((layer) => layer.active).length,
      queuedLayers: layers.filter(
        (layer) =>
          layer.active &&
          !layer.worker &&
          layer.phase !== "error" &&
          layer.target !== layer.rendered,
      ).length,
      renderedLayers: layers.filter((layer) => layer.active && layer.frame)
        .length,
      failedLayers: layers.filter(
        (layer) => layer.active && layer.phase === "error",
      ).length,
    }),
    // Only indicate datasets with no drawable frame yet; a visible frame being
    // refined, including a coarsening on zoom-out, is not a loading parent.
    loadingParents: () => {
      const parents = new Map();
      for (const layer of layers) {
        if (
          !layer.active ||
          layer.phase === "error" ||
          layer.target === layer.rendered ||
          layer.frame
        )
          continue;
        const { country, stateId } = layer.config;
        if (!country) continue;
        const parent = { country, ...(stateId ? { stateId } : {}) };
        parents.set(country + ":" + (stateId ?? ""), parent);
      }
      return [...parents.values()];
    },
    status: () =>
      layers.map(
        ({ config, active, phase, error, warning, rendered, worker }) => ({
          id: config.id,
          active,
          warm: !active && Boolean(worker),
          phase,
          error,
          warning,
          rendered,
        }),
      ),
    update(state, { enabled, level, focus = null, thresholds }) {
      const overlays = [];
      if (enabled && focus?.country === "USA" && focus.state) {
        const template = layers.find(
          (layer) => layer.config.id === "us-counties",
        )?.config;
        const id = "us-counties-" + focus.state;
        if (template && !layers.some((layer) => layer.config.id === id))
          layers.push({
            config: { ...template, id, stateId: focus.state },
            active: false,
            phase: "idle",
          });
      }
      const cone = orthographicViewCone(state);
      const candidates = layers.filter((layer) => {
        layer.active =
          enabled &&
          focusedLayerEligible(layer.config, focus) &&
          layerActive(layer.config, state, layer.active, cone, thresholds);
        return layer.active && layer.config.international;
      });
      const distance = (layer) =>
        Math.min(
          ...layer.config.caps.map((c) =>
            Math.acos(
              Math.max(
                -1,
                Math.min(1, c.cx * cone.vx + c.cy * cone.vy + c.cz * cone.vz),
              ),
            ),
          ),
        );
      candidates.sort(
        (a, b) => distance(a) - distance(b) || a.config.enter - b.config.enter,
      );
      const needsWork = (layer) =>
        layer.phase !== "error" && layer.target !== layer.rendered;
      // Eligibility is independent of worker admission. A completed layer
      // retains its frame and tree when its worker is needed elsewhere.
      for (const layer of layers) {
        if (layer.active) {
          layer.lastUsed = ++clock;
          if (!layer.original) restore(layer);
        }
        layer.target =
          Math.round(
            Math.max(0, Math.min(19, level + layer.config.offset)) * 10,
          ) / 10;
        if (
          !layer.active &&
          (layer.config.stateId ||
            (focus !== null && !focusedLayerEligible(layer.config, focus)))
        ) {
          if (layer.worker || layer.original || layer.phase === "error")
            release(layer, true);
        } else if (
          !layer.active &&
          layer.config.international &&
          (!layer.worker || layer.busy || layer.phase === "loading")
        )
          release(layer, true);
        else if (!layer.active && layer.phase === "error") release(layer, true);
      }
      const warm = layers
        .filter(
          (layer) =>
            layer.config.international && !layer.active && layer.worker,
        )
        .sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0));
      for (const layer of warm.slice(maxWarmInternationalWorkers))
        release(layer, true);
      // Retain in-flight jobs first. Complete all visible datasets in
      // center-priority order, rather than limiting which datasets can draw.
      const working = candidates.filter(
        (layer) => layer.worker && (layer.busy || layer.phase === "loading"),
      );
      const pending = candidates.filter(
        (layer) => needsWork(layer) && !working.includes(layer),
      );
      const selected = new Set(
        [...working, ...pending].slice(0, maxInternationalWorkers),
      );
      // Keep idle workers in remaining slots to avoid rebuilding indexes.
      for (const layer of candidates)
        if (selected.size < maxInternationalWorkers && layer.worker)
          selected.add(layer);
      for (const layer of candidates)
        if (layer.worker && !selected.has(layer)) park(layer);
      for (const layer of layers) {
        const { config } = layer;
        if (!layer.active) continue;
        if (!config.international || selected.has(layer)) {
          if (!layer.worker && needsWork(layer)) start(layer);
          query(layer);
        }
        const geometry = layer.frame;
        // Draw the current frame even while a coarser level is loading, so
        // zoom-out never blanks visible boundaries.
        if (geometry)
          overlays.push({
            geometry,
            color: config.color,
            width: config.width,
            quadtree: layer.quadtree,
            quadtreeLevel: layer.rendered,
            quadtreeColor: regionalQuadtreeColor(config.id),
          });
      }
      return overlays.reverse(); // Draw state boundaries above county lines.
    },
  };
}
