// Selectable D3 view projections for the globe demo. Geometry, LOD trees and
// queries are projection-independent (spherical cube faces); only the view
// layer changes. `state.rotation` is always the camera centre as a D3
// rotation, i.e. the view looks at [-rotation[0], -rotation[1]].
//
// - "globe" family projections apply the full rotation (orthographic,
//   stereographic).
// - "world" family projections stay north-up and flat: they rotate by
//   longitude only and translate vertically so the centre latitude lands on
//   the canvas centre.
//
// Orthographic always takes the original analytic code paths (cone, anchor,
// LOD), so the default demo is unchanged.
import { lonLatToVec, orthographicViewCone } from "./cull.mjs";
import { anchorRotation, globeAnchor } from "./north-up.mjs";

const RAD = Math.PI / 180;

export const DEFAULT_PROJECTION = "orthographic";
export const PROJECTION_STORAGE_KEY = "quadstream-globe-projection";

// `extent` is the fitted unit extent [width, height] at scale 1. Null means
// it is computed from the projected Sphere bounds.
export const PROJECTIONS = Object.freeze({
  orthographic: {
    label: "Globe (orthographic)",
    family: "globe",
    factory: "geoOrthographic",
    extent: [2, 2],
    maxLat: 90,
    reset: [0, -20, 0],
  },
  "equal-earth": {
    label: "Equal Earth",
    family: "world",
    factory: "geoEqualEarth",
    extent: null,
    maxLat: 90,
    reset: [0, 0, 0],
  },
  "natural-earth": {
    label: "Natural Earth",
    family: "world",
    factory: "geoNaturalEarth1",
    extent: null,
    maxLat: 90,
    reset: [0, 0, 0],
  },
  mercator: {
    label: "Mercator",
    family: "world",
    factory: "geoMercator",
    extent: null,
    // D3 clips Mercator to the ±85.05° world square.
    maxLat: 80,
    reset: [0, 0, 0],
  },
  equirectangular: {
    label: "Equirectangular",
    family: "world",
    factory: "geoEquirectangular",
    extent: null,
    maxLat: 90,
    reset: [0, 0, 0],
  },
  stereographic: {
    label: "Stereographic",
    family: "globe",
    factory: "geoStereographic",
    // Fit one hemisphere; the clip angle shows beyond it at the edges.
    extent: [2, 2],
    clipAngle: 142,
    maxLat: 90,
    reset: [0, -20, 0],
  },
});

export const PROJECTION_IDS = Object.freeze(Object.keys(PROJECTIONS));

export function normalizeProjectionId(id) {
  return Object.hasOwn(PROJECTIONS, id) ? id : DEFAULT_PROJECTION;
}

export function projectionDef(id) {
  return PROJECTIONS[normalizeProjectionId(id)];
}

export const isOrthographic = (state) =>
  normalizeProjectionId(state?.projection) === DEFAULT_PROJECTION;

// The canvas region the orthographic globe would be fitted to; LOD stays
// calibrated against it so every projection shares one pixels-per-radian scale.
export const globeFitScale = (width, height, margin = 20) =>
  Math.max(1, (Math.min(width, height) - 2 * margin) / 2);

const finite = (p) =>
  Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);

function angleBetween(a, b) {
  return Math.atan2(
    Math.hypot(
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ),
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  );
}

export function createProjectionKit(d3) {
  const instances = new Map();
  const extents = new Map();

  function create(id) {
    const def = projectionDef(id),
      projection = d3[def.factory]();
    if (def.clipAngle !== undefined) projection.clipAngle(def.clipAngle);
    return projection;
  }

  // One reusable projection per id; callers must configure before use.
  function instance(id) {
    id = normalizeProjectionId(id);
    let p = instances.get(id);
    if (!p) instances.set(id, (p = create(id)));
    return p;
  }

  function unitExtent(id) {
    id = normalizeProjectionId(id);
    const def = PROJECTIONS[id];
    if (def.extent) return def.extent;
    let extent = extents.get(id);
    if (!extent) {
      const p = create(id).rotate([0, 0, 0]).scale(1).translate([0, 0]);
      const [[x0, y0], [x1, y1]] = d3.geoPath(p).bounds({ type: "Sphere" });
      extent = [x1 - x0, y1 - y0];
      extents.set(id, extent);
    }
    return extent;
  }

  // Apply the camera to a projection in place. Orthographic matches the
  // historical rotate(rotation).scale(scale).translate(translation) exactly.
  function configure(state, projection = instance(state.projection)) {
    const def = projectionDef(state.projection),
      { rotation = [0, 0, 0], scale = 1, width = 0, height = 0 } = state,
      translation = state.translation ?? [width / 2, height / 2];
    if (def.family === "globe")
      return projection.rotate(rotation).scale(scale).translate(translation);
    projection
      .rotate([rotation[0], 0, 0])
      .scale(scale)
      .translate([0, 0]);
    const c = projection([-rotation[0], -rotation[1]]) ?? [0, 0];
    return projection.translate([translation[0] - c[0], translation[1] - c[1]]);
  }

  // Inverse with a round-trip check: points off the map (outside a world
  // outline or beyond a clip angle) return null instead of an alias.
  function invertChecked(projection, x, y, tolerance = 0.5) {
    const g = projection.invert([x, y]);
    if (!finite(g) || Math.abs(g[1]) > 90) return null;
    const q = projection(g);
    if (!finite(q) || Math.hypot(q[0] - x, q[1] - y) > tolerance) return null;
    return g;
  }

  function fullCone(state) {
    const [vx, vy, vz] = lonLatToVec(
      -(state.rotation?.[0] ?? 0),
      -(state.rotation?.[1] ?? 0),
    );
    return { vx, vy, vz, viewRadius: Math.PI, full: true, mode: "full" };
  }

  // Bounding cap of the canvas preimage. Falls back to a full-sphere cone
  // whenever the map edge is visible or the cap reaches a hemisphere, so
  // the renderer skips culling and clipping rather than relying on a cap
  // that may not cover the view.
  function viewCone(state, { edgeSamples = 24, grid = 6 } = {}) {
    if (state.viewCone) return state.viewCone;
    if (isOrthographic(state))
      return { ...orthographicViewCone(state), mode: "analytic" };
    const { width, height } = state;
    if (!(width > 0) || !(height > 0) || !(state.scale > 0))
      return fullCone(state);
    const projection = configure(state),
      boundary = [],
      interior = [];
    const corners = [
      [0, 0],
      [width, 0],
      [width, height],
      [0, height],
    ];
    for (let e = 0; e < 4; e++) {
      const [x0, y0] = corners[e],
        [x1, y1] = corners[(e + 1) % 4];
      for (let s = 0; s < edgeSamples; s++) {
        const t = s / edgeSamples,
          g = invertChecked(projection, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
        if (!g) return fullCone(state);
        boundary.push(lonLatToVec(g[0], g[1]));
      }
    }
    for (let i = 1; i < grid; i++)
      for (let j = 1; j < grid; j++) {
        const g = invertChecked(
          projection,
          (width * i) / grid,
          (height * j) / grid,
        );
        if (!g) return fullCone(state);
        interior.push(lonLatToVec(g[0], g[1]));
      }
    const all = boundary.concat(interior),
      sum = [0, 0, 0];
    for (const v of all) for (let k = 0; k < 3; k++) sum[k] += v[k];
    const len = Math.hypot(...sum);
    if (len < 1e-9) return fullCone(state);
    const center = sum.map((v) => v / len);
    let radius = 0,
      gap = 0;
    for (const v of all) radius = Math.max(radius, angleBetween(center, v));
    for (let i = 0; i < boundary.length; i++)
      gap = Math.max(
        gap,
        angleBetween(boundary[i], boundary[(i + 1) % boundary.length]),
      );
    // Between samples the true boundary can bulge by at most about one
    // sample spacing, plus a few pixels for strokes and antialiasing.
    const viewRadius = radius + gap + 4 / state.scale;
    if (!(viewRadius < Math.PI / 2)) return fullCone(state);
    return {
      vx: center[0],
      vy: center[1],
      vz: center[2],
      viewRadius,
      mode: "sampled",
    };
  }

  // Geographic anchor (radians) under a screen point, or null off the map.
  function anchor(state, x, y) {
    if (isOrthographic(state)) return globeAnchor(state, x, y);
    const g = invertChecked(configure(state), x, y);
    return g ? [g[0] * RAD, g[1] * RAD] : null;
  }

  // Camera rotation that places `point` (radians) at screen (x, y) at the
  // given scale. Orthographic uses the analytic solver. Others run damped
  // Gauss-Newton on the two camera-centre channels with a numeric Jacobian,
  // starting from the current view, and keep the best iterate.
  function solveRotation(state, point, x, y, scale = state.scale) {
    if (isOrthographic(state))
      return anchorRotation(state, point, x, y, scale);
    const keep = [state.rotation[0], state.rotation[1], 0];
    if (!point || !Number.isFinite(x) || !Number.isFinite(y) || !(scale > 0))
      return keep;
    const def = projectionDef(state.projection),
      target = [point[0] / RAD, point[1] / RAD],
      scratch = create(state.projection),
      lim = def.maxLat;
    const clampLat = (r) => [r[0], Math.max(-lim, Math.min(lim, r[1]))];
    const residual = (r) => {
      const p = configure(
        { ...state, rotation: [r[0], r[1], 0], scale },
        scratch,
      )(target);
      return finite(p) ? [p[0] - x, p[1] - y] : null;
    };
    let r = clampLat(keep),
      f = residual(r);
    if (!f) return keep;
    let err = Math.hypot(...f);
    const h = 1e-4;
    for (let it = 0; it < 12 && err > 1e-3; it++) {
      const fa = residual([r[0] + h, r[1]]),
        fb = residual([r[0], r[1] + h]);
      if (!fa || !fb) break;
      const j00 = (fa[0] - f[0]) / h,
        j10 = (fa[1] - f[1]) / h,
        j01 = (fb[0] - f[0]) / h,
        j11 = (fb[1] - f[1]) / h,
        det = j00 * j11 - j01 * j10;
      if (!Number.isFinite(det) || Math.abs(det) < 1e-12) break;
      const d0 = -(j11 * f[0] - j01 * f[1]) / det,
        d1 = -(-j10 * f[0] + j00 * f[1]) / det;
      let t = 1,
        improved = false;
      for (let k = 0; k < 8; k++, t /= 2) {
        const next = clampLat([r[0] + t * d0, r[1] + t * d1]),
          fn = residual(next);
        if (fn && Math.hypot(...fn) < err) {
          r = next;
          f = fn;
          err = Math.hypot(...fn);
          improved = true;
          break;
        }
      }
      if (!improved) break;
    }
    return [r[0], r[1], 0];
  }

  // Effective zoom ratio for LOD: local pixels-per-radian at the view centre,
  // relative to the fitted orthographic globe. It is proportional to scale,
  // so LOD never coarsens while zooming in; Mercator refines toward the poles
  // when they are centred. Taking the maximum over the view was rejected
  // because it falls as magnified polar regions leave the frame.
  // Orthographic returns scale / initialScale, the historical value.
  function lodZoomRatio(state) {
    if (!(state.initialScale > 0)) return 1;
    if (isOrthographic(state)) return state.scale / state.initialScale;
    const { width, height } = state;
    if (!(width > 0) || !(height > 0)) return 1;
    const projection = configure(state),
      e = 1e-3,
      g = [-state.rotation[0], -state.rotation[1]],
      p = projection(g),
      a = projection([g[0] + e, g[1]]),
      b = projection([g[0], g[1] + (g[1] > 89 ? -e : e)]);
    let local = state.scale;
    if (finite(p) && finite(a) && finite(b)) {
      const meridian = Math.hypot(b[0] - p[0], b[1] - p[1]) / (e * RAD),
        cos = Math.cos(g[1] * RAD),
        parallel =
          cos > 0.05
            ? Math.hypot(a[0] - p[0], a[1] - p[1]) / (e * RAD * cos)
            : 0;
      local = Math.max(meridian, parallel);
    }
    return local / globeFitScale(width, height);
  }

  // Screen viewport outline as geographic line runs (gaps where off-map).
  function viewportOutline(state, samplesPerEdge = 20) {
    const { width, height } = state;
    if (!width || !height || !(state.scale > 0)) return null;
    const projection = configure(state),
      runs = [];
    let run = [];
    const corners = [
      [0, 0],
      [width, 0],
      [width, height],
      [0, height],
    ];
    for (let e = 0; e <= 4; e++) {
      const [x0, y0] = corners[e % 4],
        [x1, y1] = corners[(e + 1) % 4];
      for (let s = 0; s < (e === 4 ? 1 : samplesPerEdge); s++) {
        const t = s / samplesPerEdge,
          g = invertChecked(projection, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
        if (g) run.push(g);
        else {
          if (run.length > 1) runs.push(run);
          run = [];
        }
      }
    }
    if (run.length > 1) runs.push(run);
    if (!runs.length) return null;
    return {
      type: "Feature",
      properties: {},
      geometry: { type: "MultiLineString", coordinates: runs },
    };
  }

  return {
    instance,
    create,
    configure,
    unitExtent,
    viewCone,
    anchor,
    solveRotation,
    lodZoomRatio,
    viewportOutline,
    invertChecked,
  };
}
