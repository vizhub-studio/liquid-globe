// Adapted from VizHub rPa9vFJ0kEvpjaJn-280C (MIT). Geometry only.
import { filterVisibleFeatures, renderLineCone } from "./cull.mjs";
import { createSphericalLineClipper } from "../../dist/index.js";
import { countVertices, createViewClipper } from "./clip.mjs";
import { createFrameBatches } from "./frame-batches.mjs";
import { countryCode } from "./geographic-focus.mjs";
import { createProjectionKit, normalizeProjectionId } from "./projections.mjs";

// Alternate a subtle light/dark overlay every 500 ms; reduced motion stays static.
export function subdivisionPulseAlpha(time, reducedMotion = false) {
  if (reducedMotion) return 0.045;
  return Math.floor(time / 500) % 2 === 0 ? 0.03 : -0.03;
}
import {
  cellBoundary,
  createCellIndex,
  createCellTraversal,
} from "./quadtree-overlay.mjs";

function geometryRings(geometry) {
  if (geometry?.type === "Polygon") return geometry.coordinates;
  if (geometry?.type === "MultiPolygon")
    return geometry.coordinates.flatMap((polygon) => polygon);
  return [];
}

function coordinateKey(point) {
  return `${Object.is(point[0], -0) ? 0 : point[0]},${Object.is(point[1], -0) ? 0 : point[1]}`;
}

function meshGeometry(geojson) {
  const edges = new Map();
  for (const feature of geojson?.features ?? []) {
    for (const ring of geometryRings(feature.geometry)) {
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1],
          b = ring[i],
          aKey = coordinateKey(a),
          bKey = coordinateKey(b);
        if (aKey === bKey) continue;
        const key = aKey < bKey ? `${aKey}|${bKey}` : `${bKey}|${aKey}`;
        if (!edges.has(key)) edges.set(key, [a, b]);
      }
    }
  }
  return {
    type: "MultiLineString",
    coordinates: [...edges.values()],
  };
}

export function createGlobeRenderer(
  d3,
  ctx,
  {
    cull = false,
    clip = false,
    onQuadtreeStats,
    createPath = () => new Path2D(),
  } = {},
) {
  const kit = createProjectionKit(d3),
    views = new Map(),
    graticule = d3.geoGraticule()();
  // One projection and path per projection id; orthographic is the default.
  function viewFor(id) {
    id = normalizeProjectionId(id);
    let view = views.get(id);
    if (!view) {
      const projection = kit.instance(id);
      view = {
        projection,
        path: d3.geoPath(projection, ctx),
        finePrecision: projection.precision(),
      };
      views.set(id, view);
    }
    return view;
  }
  let { projection, path, finePrecision } = viewFor();
  const sphere = { type: "Sphere" };
  const capCache = cull || clip ? new WeakMap() : null;
  const cellIndexes = new WeakMap();
  function indexFor(cells) {
    let index = cellIndexes.get(cells);
    if (!index) {
      index = createCellIndex(cells);
      cellIndexes.set(cells, index);
    }
    return index;
  }
  const quadtreeBatches = createFrameBatches();
  let overlayView = null;
  function cancelQuadtree() {
    quadtreeBatches.cancel();
    overlayView = null;
  }
  function quadtreeStats() {
    if (!overlayView) return null;
    const { trees, completionMs } = overlayView;
    const metrics = {
      total: 0,
      indexed: 0,
      occupied: 0,
      visited: 0,
      pruned: 0,
      rendered: 0,
      edgesRejected: 0,
      geometryMs: 0,
      completionMs,
    };
    for (const tree of trees) {
      metrics.total += tree.cells.length;
      metrics.indexed += tree.index.cursor;
      metrics.occupied += tree.index.occupied;
      for (const key of [
        "visited",
        "pruned",
        "rendered",
        "edgesRejected",
        "geometryMs",
      ])
        metrics[key] += tree.metrics[key];
    }
    return metrics;
  }
  const clipper = clip ? createViewClipper() : null;
  const meshCache = new WeakMap();
  const vertexCounts = new WeakMap();
  const vertexCount = (g) => {
    if (!g) return 0;
    let n = vertexCounts.get(g);
    if (n === undefined) vertexCounts.set(g, (n = countVertices(g)));
    return n;
  };
  const lineClipper = createSphericalLineClipper({ preserveSegments: true });
  let oceanKey;
  let ocean;
  function drawShape(g, fill, stroke) {
    ctx.beginPath();
    path(g);
    if (fill) ctx.fill();
    if (stroke) ctx.stroke();
  }
  function render(state, geojson, source, quadtree = [], overlays = []) {
    const {
      width,
      height,
      rotation,
      scale,
      translation,
      interacting,
      dpr = 1,
    } = state;
    ({ projection, path, finePrecision } = viewFor(state.projection));
    const cone = state.viewCone ?? kit.viewCone(state);
    // Downstream clip/cull helpers read the injected cone from the state.
    state = { ...state, viewCone: cone };
    const lineCone = renderLineCone(state, cone);
    const lineStats = {};
    function visibleLines(geometry, category, totalsByCategory = lineStats) {
      if ((!cull && !clip) || lineCone.full) return geometry;
      const started = performance.now();
      const { geometry: visible, stats } = lineClipper(geometry, lineCone);
      const totals = (totalsByCategory[category] ??= {
        sourceVertices: 0,
        submittedVertices: 0,
        sourceSegments: 0,
        rejectedSegments: 0,
        clippedSegments: 0,
        rejectedLines: 0,
        visitedNodes: 0,
        cacheHits: 0,
        queries: 0,
        ms: 0,
      });
      for (const key of [
        "sourceVertices",
        "submittedVertices",
        "sourceSegments",
        "rejectedSegments",
        "clippedSegments",
        "rejectedLines",
        "visitedNodes",
      ])
        totals[key] += stats[key];
      totals.cacheHits += Number(stats.cacheHit);
      totals.queries++;
      totals.ms += performance.now() - started;
      return visible.coordinates.length ? visible : null;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    kit.configure({ ...state, rotation, scale, translation }, projection);
    ctx.save();
    const key = `${width}x${height}`;
    if (key !== oceanKey) {
      oceanKey = key;
      ocean = ctx.createRadialGradient(
        width * 0.35,
        height * 0.3,
        0,
        width * 0.35,
        height * 0.3,
        Math.max(width, height) * 0.75,
      );
      ocean.addColorStop(0, "#2e2a5c");
      ocean.addColorStop(0.6, "#1e1c46");
      ocean.addColorStop(1, "#12122c");
    }
    ctx.fillStyle = ocean;
    ctx.strokeStyle = "#b7a9f5";
    ctx.lineWidth = 1.5;
    drawShape(sphere, true, true);
    ctx.strokeStyle = "#5c5c96";
    ctx.globalAlpha = 0.4;
    ctx.lineWidth = 0.5;
    const visibleGraticule = visibleLines(graticule, "graticule");
    if (visibleGraticule) drawShape(visibleGraticule, false, true);
    ctx.fillStyle = "#2b2856";
    ctx.strokeStyle = "#8f86d9";
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = 0.5;
    let target = geojson,
      stats = null;
    if (cone.full) {
      // The whole map is in view: D3 does all clipping. Keep the clipper's
      // stats shape for diagnostics.
      if (clipper) {
        const features = geojson?.features?.length ?? 0,
          vertices = vertexCount(geojson);
        stats = {
          mode: "full",
          rebuilt: false,
          features,
          sourceFeatures: features,
          vertices,
          sourceVertices: vertices,
          rings: { kept: 0, clipped: 0, wrapped: 0, dropped: 0 },
          stream: { classified: 0, inside: 0, outside: 0 },
        };
      }
    } else if (clipper) {
      const res = clipper(geojson, state, source);
      target = res.geojson;
      stats = res.stats;
    } else if (cull)
      target = filterVisibleFeatures(geojson, state, capCache, source);
    if (target?.features?.length) {
      projection.precision(finePrecision);
      ctx.beginPath();
      path(target);
      ctx.fill();
      // Batch the coverage tint into one additional path, before loading overlays.
      const available = state.subdivisionCountries;
      if (available?.size) {
        const features = target.features.filter((feature) =>
          available.has(countryCode(feature)),
        );
        if (features.length) {
          ctx.save();
          ctx.globalAlpha = 0.05;
          ctx.fillStyle = "#ffffff";
          drawShape({ type: "FeatureCollection", features }, true, false);
          ctx.restore();
        }
      }
      const parents = state.loadingParents ?? [];
      const alpha = state.loadingPulseAlpha ?? 0;
      if (parents.length && alpha !== 0) {
        ctx.save();
        ctx.globalAlpha = Math.abs(alpha);
        ctx.fillStyle = alpha > 0 ? "#ffffff" : "#000000";
        const countries = new Set(
          parents.filter((p) => !p.stateId).map((p) => p.country),
        );
        for (const feature of target.features) {
          const code = countryCode(feature);
          if (countries.has(code)) {
            drawShape(feature, true, false);
            continue;
          }
          if (code !== "USA") continue;
          const states = parents.filter((p) => p.country === code && p.stateId);
          if (!states.length) continue;
          // Keep the state highlight inside the currently rendered land polygon.
          ctx.save();
          ctx.beginPath();
          path(feature);
          ctx.clip();
          for (const parent of states) {
            const polygon = state.loadingStateFeatures?.get(parent.stateId);
            if (polygon) drawShape(polygon, true, false);
          }
          ctx.restore();
        }
        ctx.restore();
      }
      const unavailable = state.unavailableSubdivision;
      if (unavailable) {
        const features = target.features.filter(
          (feature) => countryCode(feature) === unavailable.country,
        );
        if (features.length) {
          ctx.save();
          ctx.globalAlpha = Math.abs(unavailable.alpha);
          ctx.fillStyle = unavailable.alpha > 0 ? "#ffffff" : "#000000";
          drawShape({ type: "FeatureCollection", features }, true, false);
          ctx.restore();
        }
      }
      let mesh = meshCache.get(target);
      if (!mesh) {
        mesh = meshGeometry(target);
        meshCache.set(target, mesh);
      }
      ctx.beginPath();
      const visibleMesh = clipper ? mesh : visibleLines(mesh, "worldMesh");
      if (visibleMesh) {
        path(visibleMesh);
        ctx.stroke();
      }
    }
    for (const { geometry, color, width } of overlays) {
      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      const visible = visibleLines(geometry, "regional");
      if (visible) drawShape(visible, false, true);
    }
    if (state.showQuadtree && !interacting) {
      const blendMode = ["overlay", "lighten"].includes(state.quadtreeBlendMode)
        ? state.quadtreeBlendMode
        : "source-over";
      // Only camera/projection/backing-store changes invalidate projected
      // paths. Loading pulses and new regional frames repaint the base, not
      // the retained quadtree traversal. Compare values, not state identity.
      const viewKey = JSON.stringify([
        normalizeProjectionId(state.projection),
        width,
        height,
        dpr,
        rotation,
        scale,
        translation,
        cone.vx,
        cone.vy,
        cone.vz,
        cone.viewRadius,
        Boolean(cone.full),
        blendMode,
      ]);
      if (overlayView?.key !== viewKey) {
        cancelQuadtree();
        overlayView = {
          key: viewKey,
          trees: [],
          batches: [],
          started: performance.now(),
          completionMs: null,
        };
      }
      const view = overlayView;
      const requested = [
        {
          cells: quadtree,
          level: state.quadtreeLevel ?? Infinity,
          color: "yellow",
        },
        ...overlays.map((overlay) => ({
          cells: overlay.quadtree,
          level: overlay.quadtreeLevel,
          color: overlay.quadtreeColor,
        })),
      ].filter((tree) => tree.cells?.length);
      const unused = new Set(view.trees);
      const trees = requested.map((tree) => {
        const retained = [...unused].find(
          (old) =>
            old.cells === tree.cells &&
            old.level === tree.level &&
            old.color === tree.color,
        );
        if (retained) {
          unused.delete(retained);
          return retained;
        }
        return {
          ...tree,
          index: indexFor(tree.cells),
          metrics: {
            visited: 0,
            pruned: 0,
            rendered: 0,
            edgesRejected: 0,
            geometryMs: 0,
          },
          lineStats: {},
          traversal: null,
          done: false,
        };
      });
      const changed =
        trees.length !== view.trees.length ||
        trees.some((tree, i) => tree !== view.trees[i]);
      if (changed) {
        // Reschedule the queue, not its retained cursors or projected paths.
        quadtreeBatches.cancel();
        view.trees = trees;
        view.batches = view.batches.filter(({ tree }) => !unused.has(tree));
        view.completionMs = null;
      }
      function paint({ tree, batch }) {
        ctx.save();
        try {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.globalCompositeOperation = blendMode;
          ctx.globalAlpha = tree.color === "yellow" ? 0.2 : 0.65;
          ctx.strokeStyle = tree.color;
          ctx.lineWidth = 0.5;
          ctx.stroke(batch);
        } finally {
          ctx.restore();
        }
      }
      // Reapply in publication order with the original canvas blend mode,
      // rather than blending a flattened transparent raster over the base.
      for (const batch of view.batches) paint(batch);
      // Read live clipping totals even when the last base frame has already
      // been published and the cooperative overlay is still completing.
      Object.defineProperty(lineStats, "quadtree", {
        enumerable: true,
        get() {
          let combined;
          for (const tree of trees) {
            const totals = tree.lineStats.quadtree;
            if (!totals) continue;
            combined ??= {};
            for (const [key, value] of Object.entries(totals))
              combined[key] = (combined[key] ?? 0) + value;
          }
          return combined;
        },
      });
      if (changed && trees.length) {
        let current = 0,
          batch = null,
          batchPath = null;
        function flush() {
          if (!batch) return;
          const entry = { tree: trees[current], batch };
          view.batches.push(entry);
          paint(entry);
          batch = batchPath = null;
        }
        function hasWork() {
          while (current < trees.length) {
            const tree = trees[current];
            if (!tree.done) {
              if (tree.index.cursor < tree.cells.length) return true;
              tree.traversal ??= createCellTraversal(
                tree.index,
                cone,
                tree.level,
                tree.metrics,
              );
              if (tree.traversal.hasWork()) return true;
              tree.done = true;
            }
            flush();
            current++;
          }
          return false;
        }
        quadtreeBatches.startWork(
          hasWork,
          () => {
            const tree = trees[current];
            if (tree.index.cursor < tree.cells.length) {
              tree.index.step();
              return;
            }
            tree.traversal.step((cell) => {
              const before = performance.now();
              const edges = cellBoundary(cell, cone.full ? null : cone);
              const boundary =
                edges && visibleLines(edges, "quadtree", tree.lineStats);
              tree.metrics.geometryMs += performance.now() - before;
              if (!boundary) return false;
              if (!batch) {
                batch = createPath();
                batchPath = d3.geoPath(projection, batch);
              }
              batchPath(boundary);
              return true;
            });
          },
          {
            begin() {},
            end: flush,
            complete() {
              view.completionMs = performance.now() - view.started;
              onQuadtreeStats?.(quadtreeStats());
            },
          },
        );
      }
      if (!trees.length) cancelQuadtree();
    } else {
      cancelQuadtree();
    }
    ctx.restore();
    // `visible` is exactly what was handed to d3 for the land layer.
    return { visible: target, stats, lineStats };
  }
  render.cancelQuadtree = cancelQuadtree;
  render.quadtreeStats = quadtreeStats;
  return render;
}
