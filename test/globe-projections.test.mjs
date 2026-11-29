import test from "node:test";
import assert from "node:assert/strict";
import * as d3 from "d3";
import {
  DEFAULT_PROJECTION,
  PROJECTIONS,
  PROJECTION_IDS,
  createProjectionKit,
  normalizeProjectionId,
} from "../examples/globe/projections.mjs";
import { lonLatToVec, orthographicViewCone } from "../examples/globe/cull.mjs";
import {
  createGlobeInteraction,
  resizedView,
} from "../examples/globe/interaction.mjs";
import { createCamera } from "../examples/globe/physics.mjs";
import { createGlobeRenderer } from "../examples/globe/map.mjs";
import { projectedViewportRing } from "../examples/globe/minimap.mjs";
import { fixture } from "../examples/globe/fixture.mjs";

const kit = createProjectionKit(d3);
const RAD = Math.PI / 180;
const OTHERS = PROJECTION_IDS.filter((id) => id !== DEFAULT_PROJECTION);

// Deterministic PRNG so failures reproduce.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function view(id, { width = 900, height = 600, zoom = 1, rotation } = {}) {
  const fitted = resizedView({}, width, height, 20, kit.unitExtent(id));
  return {
    projection: id,
    rotation: rotation ?? [...PROJECTIONS[id].reset],
    ...fitted,
    scale: fitted.initialScale * zoom,
  };
}

const angle = (a, b) =>
  Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));

test("registry offers orthographic plus five D3 core projections", () => {
  assert.equal(DEFAULT_PROJECTION, "orthographic");
  assert.deepEqual(PROJECTION_IDS, [
    "orthographic",
    "equal-earth",
    "natural-earth",
    "mercator",
    "equirectangular",
    "stereographic",
  ]);
  for (const id of PROJECTION_IDS) {
    assert.equal(typeof d3[PROJECTIONS[id].factory], "function", id);
    const [w, h] = kit.unitExtent(id);
    assert.ok(w > 0 && h > 0 && Number.isFinite(w + h), id);
  }
  assert.equal(normalizeProjectionId("nope"), "orthographic");
  assert.equal(normalizeProjectionId(undefined), "orthographic");
  assert.equal(normalizeProjectionId("mercator"), "mercator");
});

test("orthographic paths are unchanged: fit, configure, cone, LOD", () => {
  for (const [w, h] of [
    [800, 600],
    [375, 812],
    [1920, 1080],
  ]) {
    assert.deepEqual(
      resizedView({}, w, h, 20, kit.unitExtent("orthographic")),
      resizedView({}, w, h),
    );
  }
  const state = {
    ...resizedView({}, 800, 600),
    rotation: [12, -34, 0],
    scale: 900,
  };
  const p = kit.configure(state),
    ref = d3
      .geoOrthographic()
      .rotate(state.rotation)
      .scale(state.scale)
      .translate(state.translation);
  for (const point of [
    [0, 0],
    [-12, 34],
    [40, 10],
  ])
    assert.deepEqual(p(point), ref(point));
  const { mode, ...cone } = kit.viewCone(state);
  assert.equal(mode, "analytic");
  assert.deepEqual(cone, orthographicViewCone(state));
  assert.equal(kit.lodZoomRatio(state), state.scale / state.initialScale);
});

test("world projections centre the camera on the canvas, north up", () => {
  for (const id of OTHERS.filter((i) => PROJECTIONS[i].family === "world")) {
    const state = view(id, { zoom: 3, rotation: [-40, -25, 0] }),
      p = kit.configure(state),
      [cx, cy] = p([40, 25]);
    assert.ok(Math.abs(cx - 450) < 1e-6 && Math.abs(cy - 300) < 1e-6, id);
    // North is up: increasing latitude moves straight up the screen.
    const [nx, ny] = p([40, 26]);
    assert.ok(Math.abs(nx - cx) < 1e-6 && ny < cy, id);
  }
});

test("sampled cones contain every visible pixel; 1x maps are full", () => {
  const random = rng(7);
  for (const id of OTHERS) {
    if (PROJECTIONS[id].family === "world")
      assert.equal(kit.viewCone(view(id)).full, true, id + " at 1x");
    let sampled = 0;
    for (let trial = 0; trial < 24; trial++) {
      const lim = PROJECTIONS[id].maxLat,
        state = view(id, {
          zoom: 2 ** (1 + random() * 6),
          rotation: [
            random() * 360 - 180,
            (random() * 2 - 1) * Math.min(lim, 85),
            0,
          ],
        }),
        cone = kit.viewCone(state);
      if (cone.full) continue;
      sampled++;
      assert.ok(cone.viewRadius < Math.PI / 2, id);
      const p = kit.configure(state),
        axis = [cone.vx, cone.vy, cone.vz];
      for (let x = 0; x <= state.width; x += state.width / 40)
        for (let y = 0; y <= state.height; y += state.height / 30) {
          const g = kit.invertChecked(p, x, y);
          assert.ok(g, `${id} pixel ${x},${y} must be on the map`);
          assert.ok(
            angle(axis, lonLatToVec(g[0], g[1])) <= cone.viewRadius,
            `${id} pixel ${x},${y} outside cone`,
          );
        }
    }
    assert.ok(sampled >= 8, `${id} exercised ${sampled} sampled cones`);
  }
});

test("wheel-style zoom keeps the geographic anchor under the pointer", () => {
  const random = rng(11);
  for (const id of PROJECTION_IDS) {
    let checked = 0;
    for (let trial = 0; trial < 30; trial++) {
      const state = view(id, {
          zoom: 1 + random() * 20,
          rotation: [random() * 360 - 180, random() * 120 - 60, 0],
        }),
        x = state.width * (0.2 + 0.6 * random()),
        y = state.height * (0.2 + 0.6 * random()),
        anchor = kit.anchor(state, x, y);
      if (!anchor) continue;
      const scale = state.scale * (random() < 0.5 ? 1.25 : 0.8),
        rotation = kit.solveRotation(state, anchor, x, y, scale);
      if (Math.abs(rotation[1]) >= PROJECTIONS[id].maxLat - 1e-9) continue;
      const p = kit.configure({ ...state, rotation, scale }, kit.create(id))([
        anchor[0] / RAD,
        anchor[1] / RAD,
      ]);
      assert.ok(
        Math.hypot(p[0] - x, p[1] - y) < 0.5,
        `${id} anchor drift ${Math.hypot(p[0] - x, p[1] - y)}`,
      );
      assert.equal(rotation[2], 0);
      checked++;
    }
    assert.ok(checked >= 15, `${id} checked ${checked}`);
  }
});

test("off-map points have no anchor", () => {
  // Far outside the Equal Earth outline at 1x.
  assert.equal(kit.anchor(view("equal-earth"), 2, 2), null);
});

test("LOD follows centre map scale and never drops on zoom-in", () => {
  const equator = view("mercator", { zoom: 8, rotation: [0, 0, 0] }),
    north = view("mercator", { zoom: 8, rotation: [0, -70, 0] }),
    a = kit.lodZoomRatio(equator),
    b = kit.lodZoomRatio(north);
  // Mercator magnifies by sec(latitude).
  assert.ok(Math.abs(b / a - 1 / Math.cos(70 * RAD)) < 1e-3, `${b / a}`);
  for (const id of OTHERS) {
    let previous = 0;
    for (const zoom of [1, 1.5, 2, 3, 4, 8, 32]) {
      const r = kit.lodZoomRatio(view(id, { zoom, rotation: [10, -20, 0] }));
      assert.ok(Number.isFinite(r) && r > previous, `${id} ${zoom}x`);
      previous = r;
    }
  }
});

test("camera latitude limits clamp the view centre", () => {
  const camera = createCamera();
  camera.setLimits({ latMax: 80 });
  camera.setGoal({ lat: -89 });
  camera.snap();
  assert.equal(camera.pos[1], -80);
  camera.setLimits({ latMax: 90 });
  camera.setGoal({ lat: 89 });
  camera.snap();
  assert.equal(camera.pos[1], 89);
});

test("interaction uses injected projection anchoring", () => {
  const calls = [];
  let state = view("equal-earth", { zoom: 4 });
  const gesture = createGlobeInteraction({
    getState: () => state,
    update: (patch) => (state = { ...state, ...patch }),
    anchorAt: (s, x, y) => (calls.push("anchor"), kit.anchor(s, x, y)),
    solveRotation: (...args) => (
      calls.push("solve"),
      kit.solveRotation(...args)
    ),
    setTimer: () => 0,
    clearTimer: () => {},
  });
  const target = kit.anchor(state, 300, 200);
  gesture.down(1, 300, 200);
  gesture.move(1, 360, 260);
  gesture.up(1);
  assert.ok(calls.includes("anchor") && calls.includes("solve"));
  const p = kit.configure(state)([target[0] / RAD, target[1] / RAD]);
  assert.ok(Math.hypot(p[0] - 360, p[1] - 260) < 0.5);
});

function mockCtx() {
  const counts = { fill: 0, stroke: 0 };
  return {
    counts,
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    arc() {},
    clip() {},
    setLineDash() {},
    fill() {
      counts.fill++;
    },
    stroke() {
      counts.stroke++;
    },
    createRadialGradient: () => ({ addColorStop() {} }),
  };
}

test("renderer draws every projection; full maps skip culling", () => {
  for (const id of PROJECTION_IDS) {
    for (const zoom of [1, 6]) {
      const ctx = mockCtx(),
        render = createGlobeRenderer(d3, ctx, { cull: true, clip: true }),
        state = { ...view(id, { zoom }), dpr: 1, interacting: false },
        { visible, stats } = render(state, fixture, fixture);
      assert.ok(ctx.counts.fill > 0, `${id} ${zoom}x drew`);
      if (kit.viewCone(state).full) {
        assert.equal(visible, fixture, `${id} ${zoom}x full map`);
        assert.equal(stats.mode, "full");
        assert.equal(stats.features, fixture.features.length);
        assert.ok(stats.vertices > 0 && stats.rings.kept === 0);
      }
    }
  }
});

test("minimap viewport outline works for every projection", () => {
  for (const id of PROJECTION_IDS) {
    const ring = projectedViewportRing(d3, view(id, { zoom: 6 }));
    assert.ok(ring, id);
    const coords =
      ring.geometry.type === "LineString"
        ? [ring.geometry.coordinates]
        : ring.geometry.coordinates;
    assert.ok(coords.flat().length >= 20, id);
    for (const [lon, lat] of coords.flat())
      assert.ok(Number.isFinite(lon) && Math.abs(lat) <= 90, id);
  }
});
