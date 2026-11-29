import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as d3 from "d3";
import { createGlobeRenderer } from "../examples/globe/map.mjs";

function createMockCtx() {
  const counts = {
    beginPath: 0,
    fill: 0,
    stroke: 0,
    createRadialGradient: 0,
  };
  const stack = [];
  const ctx = {
    counts,
    globalCompositeOperation: "source-over",
    strokes: [],
    paths: [],
    setTransform() {},
    clearRect() {
      this.paths.length = 0;
    },
    save() {
      stack.push(this.globalCompositeOperation);
    },
    restore() {
      this.globalCompositeOperation = stack.pop();
    },
    beginPath() {
      counts.beginPath += 1;
    },
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {
      counts.fill += 1;
    },
    stroke(path) {
      counts.stroke += 1;
      this.strokes.push(this.globalCompositeOperation);
      if (path) this.paths.push(path);
    },
    createRadialGradient() {
      counts.createRadialGradient += 1;
      return { addColorStop() {} };
    },
  };
  return ctx;
}

function createMockPath() {
  return { moveTo() {}, lineTo() {}, closePath() {}, arc() {} };
}

function makeState(overrides = {}) {
  const width = overrides.width ?? 800;
  const height = overrides.height ?? 600;
  return {
    width,
    height,
    rotation: [0, 0, 0],
    scale: 250,
    translation: [width / 2, height / 2],
    interacting: false,
    dpr: 1,
    ...overrides,
  };
}

function makePolygonFeatures(count) {
  const features = [];
  for (let i = 0; i < count; i += 1) {
    const lon = -60 + (i % 10) * 10;
    const lat = -40 + Math.floor(i / 10) * 15;
    features.push({
      type: "Feature",
      properties: { id: i },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [lon, lat],
            [lon + 5, lat],
            [lon + 5, lat + 5],
            [lon, lat + 5],
            [lon, lat],
          ],
        ],
      },
    });
  }
  return { type: "FeatureCollection", features };
}

describe("createGlobeRenderer", () => {
  it("batches all land features into O(1) path/fill/stroke calls", () => {
    for (const count of [1, 10, 50]) {
      const ctx = createMockCtx();
      const render = createGlobeRenderer(d3, ctx);
      render(makeState(), makePolygonFeatures(count));

      // Ocean, graticule, land fill, and deduplicated land boundary mesh.
      assert.equal(ctx.counts.beginPath, 4);
      assert.equal(ctx.counts.fill, 2);
      assert.equal(ctx.counts.stroke, 3);
    }
  });

  it("draws sphere and graticule when geojson is empty or undefined", () => {
    for (const geojson of [
      undefined,
      { type: "FeatureCollection", features: [] },
    ]) {
      const ctx = createMockCtx();
      const render = createGlobeRenderer(d3, ctx);

      assert.doesNotThrow(() => render(makeState(), geojson));
      assert.equal(ctx.counts.beginPath, 2);
      assert.equal(ctx.counts.fill, 1);
      assert.equal(ctx.counts.stroke, 2);
    }
  });

  it("applies quadtree blend modes only to incremental strokes", () => {
    const oldRequest = globalThis.requestAnimationFrame;
    const oldCancel = globalThis.cancelAnimationFrame;
    const frames = new Map();
    let nextId = 0;
    globalThis.requestAnimationFrame = (fn) => {
      frames.set(++nextId, fn);
      return nextId;
    };
    globalThis.cancelAnimationFrame = (id) => frames.delete(id);
    try {
      const ctx = createMockCtx();
      const render = createGlobeRenderer(d3, ctx, {
        createPath: createMockPath,
      });
      const cells = [{ face: "+X", level: 1, i: 0, j: 0 }];
      for (const [mode, expected] of [
        [undefined, "source-over"],
        ["overlay", "overlay"],
        ["lighten", "lighten"],
        ["source-over", "source-over"],
        ["invalid", "source-over"],
      ]) {
        ctx.strokes.length = 0;
        render(
          makeState({ showQuadtree: true, quadtreeBlendMode: mode }),
          makePolygonFeatures(1),
          undefined,
          cells.slice(),
        );
        assert.ok(ctx.strokes.every((stroke) => stroke === "source-over"));
        const baseCount = ctx.strokes.length;
        for (let i = 0; frames.size && i < 100; i++) {
          const [id, fn] = frames.entries().next().value;
          frames.delete(id);
          fn();
        }
        assert.equal(frames.size, 0);
        assert.ok(ctx.strokes.length > baseCount);
        assert.ok(
          ctx.strokes.slice(baseCount).every((stroke) => stroke === expected),
        );
        assert.equal(ctx.globalCompositeOperation, "source-over");
      }
    } finally {
      if (oldRequest === undefined) delete globalThis.requestAnimationFrame;
      else globalThis.requestAnimationFrame = oldRequest;
      if (oldCancel === undefined) delete globalThis.cancelAnimationFrame;
      else globalThis.cancelAnimationFrame = oldCancel;
    }
  });

  it("retains incremental and completed paths across loading pulses and regional arrivals", () => {
    const oldRequest = globalThis.requestAnimationFrame;
    const oldCancel = globalThis.cancelAnimationFrame;
    const frames = new Map();
    let nextId = 0;
    globalThis.requestAnimationFrame = (fn) => {
      frames.set(++nextId, fn);
      return nextId;
    };
    globalThis.cancelAnimationFrame = (id) => frames.delete(id);
    function tick() {
      const [id, fn] = frames.entries().next().value;
      frames.delete(id);
      fn();
    }
    try {
      const ctx = createMockCtx();
      const render = createGlobeRenderer(d3, ctx, {
        createPath: createMockPath,
      });
      const cells = Array.from({ length: 1024 }, (_, i) => ({
        face: "+X",
        level: 5,
        i: i % 32,
        j: Math.floor(i / 32),
      }));
      const geojson = makePolygonFeatures(1);
      const draw = (overrides = {}, overlays = []) =>
        render(
          makeState({
            showQuadtree: true,
            loadingParents: [{ country: "USA" }],
            loadingPulseAlpha: 0.03,
            ...overrides,
          }),
          geojson,
          undefined,
          cells,
          overlays,
        );
      draw();
      assert.equal(frames.size, 1);
      for (let i = 0; !ctx.paths.length && frames.size && i < 100; i++)
        tick();
      assert.ok(ctx.paths.length);
      assert.equal(frames.size, 1, "the world tree must still have work");
      const firstPath = ctx.paths[0];
      const before = render.quadtreeStats();
      const pending = [...frames.keys()];
      draw({ loadingPulseAlpha: -0.03 });
      assert.deepEqual([...frames.keys()], pending);
      assert.equal(ctx.paths[0], firstPath);
      assert.deepEqual(render.quadtreeStats(), before);

      const regional = {
        geometry: { type: "MultiLineString", coordinates: [] },
        color: "white",
        width: 1,
        quadtree: [{ face: "+X", level: 1, i: 1, j: 1 }],
        quadtreeLevel: 1,
        quadtreeColor: "cyan",
      };
      draw({}, [regional]);
      assert.equal(ctx.paths[0], firstPath);
      assert.equal(render.quadtreeStats().rendered, before.rendered);
      assert.equal(render.quadtreeStats().total, cells.length + 1);
      // Repeated base clears must neither starve the scheduler nor discard
      // any published path. Each pulse uses fresh state/overlay descriptors.
      for (let i = 0; frames.size && i < 1000; i++) {
        tick();
        const progress = render.quadtreeStats();
        draw({ loadingPulseAlpha: i % 2 ? 0.03 : -0.03 }, [{ ...regional }]);
        assert.equal(ctx.paths[0], firstPath);
        assert.deepEqual(render.quadtreeStats(), progress);
      }
      assert.equal(frames.size, 0);
      const complete = render.quadtreeStats();
      assert.equal(complete.indexed, cells.length + 1);
      assert.equal(complete.rendered, cells.length + 1);
      assert.notEqual(complete.completionMs, null);
      const paths = ctx.paths.slice();
      draw({}, [{ ...regional }]);
      assert.deepEqual(ctx.paths, paths);
      assert.equal(frames.size, 0);

      draw(); // removing a region must not restart the world
      assert.equal(render.quadtreeStats().rendered, cells.length);
      assert.equal(frames.size, 0);
      assert.ok(ctx.paths.length < paths.length);
      assert.equal(ctx.paths[0], firstPath);

      draw({ rotation: [15, 0, 0] });
      assert.equal(ctx.paths.length, 0);
      assert.equal(render.quadtreeStats().rendered, 0);
      assert.equal(frames.size, 1);
      draw({ showQuadtree: false });
      assert.equal(render.quadtreeStats(), null);
      assert.equal(frames.size, 0);
      draw();
      assert.equal(frames.size, 1);
      render.cancelQuadtree();
      assert.equal(frames.size, 0);
      assert.equal(render.quadtreeStats(), null);
    } finally {
      if (oldRequest === undefined) delete globalThis.requestAnimationFrame;
      else globalThis.requestAnimationFrame = oldRequest;
      if (oldCancel === undefined) delete globalThis.cancelAnimationFrame;
      else globalThis.cancelAnimationFrame = oldCancel;
    }
  });

  it("caches ocean RadialGradient by width x height", () => {
    const ctx = createMockCtx();
    const render = createGlobeRenderer(d3, ctx);
    const geojson = makePolygonFeatures(1);

    render(makeState({ width: 800, height: 600 }), geojson);
    render(
      makeState({ width: 800, height: 600, rotation: [30, 0, 0] }),
      geojson,
    );
    assert.equal(ctx.counts.createRadialGradient, 1);

    render(makeState({ width: 1024, height: 600 }), geojson);
    assert.equal(ctx.counts.createRadialGradient, 2);

    render(makeState({ width: 1024, height: 768 }), geojson);
    assert.equal(ctx.counts.createRadialGradient, 3);
  });
});
