import test from "node:test";
import assert from "node:assert/strict";
import {
  createSphericalLineClipper,
  clipLineToCone,
  edgeIntersectsCone,
  computeFeatureCap,
  isCapVisible,
} from "../dist/index.js";
import { lonLatToVec } from "../dist/spherical-cull.js";
import {
  orthographicViewCone,
  renderLineCone,
} from "../examples/globe/cull.mjs";

const coneAt = (lon, lat, radius) => {
  const [vx, vy, vz] = lonLatToVec(lon, lat);
  return { vx, vy, vz, viewRadius: (radius * Math.PI) / 180 };
};
const line = (...coordinates) => ({ type: "LineString", coordinates });
const multi = (...coordinates) => ({ type: "MultiLineString", coordinates });
const near = (a, b, tolerance = 1e-7) =>
  assert.ok(Math.abs(a - b) < tolerance, `${a} != ${b}`);
const inside = (point, cone) => {
  const [x, y, z] = lonLatToVec(...point);
  return (
    x * cone.vx + y * cone.vy + z * cone.vz >= Math.cos(cone.viewRadius) - 1e-9
  );
};

test("a crossing with two outside endpoints is clipped to the actual arc", () => {
  const cone = coneAt(0, 0, 10);
  const input = [
    [-30, 0],
    [30, 0],
  ];
  assert.equal(
    edgeIntersectsCone(
      lonLatToVec(...input[0]),
      lonLatToVec(...input[1]),
      cone,
    ),
    true,
  );
  const [visible] = clipLineToCone(input, cone);
  assert.equal(visible.length, 2);
  near(visible[0][0], -10);
  near(visible[1][0], 10);
  near(visible[0][1], 0);
  near(visible[1][1], 0);
});

test("fully contained lines retain source points and off-screen lines are omitted", () => {
  const nearLine = [
    [-2, 0],
    [0, 1],
    [2, 0],
  ];
  const farLine = [
    [170, 0],
    [175, 0],
    [178, 1],
  ];
  const source = multi(nearLine, farLine);
  const snapshot = structuredClone(source);
  const cone = coneAt(0, 0, 10);
  const clip = createSphericalLineClipper();
  const result = clip(source, cone);
  assert.deepEqual(result.geometry.coordinates, [nearLine]);
  assert.equal(result.geometry.coordinates[0][0], nearLine[0]);
  assert.equal(result.stats.rejectedLines, 1);
  assert.equal(result.stats.rejectedSegments, 2);
  assert.equal(result.stats.submittedVertices, 3);
  assert.deepEqual(source, snapshot);
  const repeated = clip(source, { ...cone });
  assert.equal(repeated.stats.cacheHit, true);
  assert.equal(repeated.geometry, result.geometry);
  assert.deepEqual(clip(source, coneAt(175, 0, 10)).geometry.coordinates, [
    farLine,
  ]);
  assert.equal(clip(source, cone).stats.cacheHit, false);
});

test("clipping a line that exits and reenters creates no synthetic connecting edge", () => {
  const coordinates = [
    [0, 0],
    [30, 0],
    [30, 30],
    [0, 2],
  ];
  const cone = coneAt(0, 0, 10);
  const result = createSphericalLineClipper()(line(...coordinates), cone);
  assert.equal(result.geometry.coordinates.length, 2);
  assert.deepEqual(result.geometry.coordinates[0][0], coordinates[0]);
  assert.deepEqual(result.geometry.coordinates[1].at(-1), coordinates.at(-1));
  for (const run of result.geometry.coordinates)
    for (const point of run) assert.ok(inside(point, cone));
});

test("antimeridian, polar, tangent and full hemisphere arcs survive", () => {
  for (const [coordinates, cone] of [
    [
      [
        [160, 0],
        [-160, 0],
      ],
      coneAt(180, 0, 5),
    ],
    [
      [
        [0, 80],
        [180, 80],
      ],
      coneAt(0, 90, 3),
    ],
    [
      [
        [-20, 0],
        [20, 0],
      ],
      coneAt(0, 10, 10),
    ],
    [
      [
        [-120, 0],
        [0, 0],
        [120, 0],
      ],
      coneAt(0, 0, 90),
    ],
  ]) {
    const result = clipLineToCone(coordinates, cone);
    assert.ok(result.length > 0);
    for (const run of result)
      for (const point of run) assert.ok(inside(point, cone));
  }
});

test("conservative line caps cull distant features but never reject an ambiguous long arc", () => {
  const feature = (geometry) => ({ type: "Feature", properties: {}, geometry });
  const cone = coneAt(0, 0, 5);
  assert.equal(
    isCapVisible(computeFeatureCap(feature(line([170, 0], [175, 0]))), cone),
    false,
  );
  assert.equal(
    isCapVisible(computeFeatureCap(feature(line([-50, 0], [50, 0]))), cone),
    true,
  );
  assert.equal(
    isCapVisible(computeFeatureCap(feature(line([0, 0], [180, 0]))), cone),
    true,
  );
});

test("hierarchical queries skip large invisible blocks and agree with individual arcs", () => {
  const coordinates = Array.from({ length: 4097 }, (_, i) => [
    -170 + (i * 340) / 4096,
    0,
  ]);
  const source = line(...coordinates);
  const clip = createSphericalLineClipper();
  for (const center of [-120, 0, 120]) {
    const cone = coneAt(center, 0, 2);
    const result = clip(source, cone);
    assert.ok(result.stats.rejectedSegments > 3900);
    assert.ok(result.stats.visitedNodes < 100);
    const expected = coordinates
      .slice(1)
      .filter((p, i) =>
        edgeIntersectsCone(
          lonLatToVec(...coordinates[i]),
          lonLatToVec(...p),
          cone,
        ),
      ).length;
    assert.equal(
      result.stats.sourceSegments - result.stats.rejectedSegments,
      expected,
    );
    for (const run of result.geometry.coordinates)
      for (const p of run) assert.ok(inside(p, cone));
  }
});

test("off-center projections use a conservative cone and zoom out to a hemisphere", () => {
  const state = {
    width: 800,
    height: 600,
    scale: 2000,
    rotation: [0, 0, 0],
    translation: [100, 100],
  };
  const cone = orthographicViewCone(state);
  near(cone.viewRadius, Math.asin(Math.hypot(700, 500) / 2000));
  assert.equal(
    orthographicViewCone({ ...state, scale: 100 }).viewRadius,
    Math.PI / 2,
  );
  assert.equal(orthographicViewCone({ ...state, viewCone: cone }), cone);
});

test("render mode preserves crossing endpoints and drops invisible segments", () => {
  const points = [
    [-30, 0],
    [0, 0],
    [30, 0],
    [40, 0],
    [50, 0],
    [0, 2],
  ];
  const source = line(...points);
  const clip = createSphericalLineClipper({ preserveSegments: true });
  const result = clip(source, coneAt(0, 0, 10));
  assert.deepEqual(result.geometry.coordinates, [
    points.slice(0, 3),
    points.slice(4),
  ]);
  assert.equal(result.geometry.coordinates[0][0], points[0]);
  assert.equal(result.stats.rejectedSegments, 2);
  assert.equal(result.stats.clippedSegments, 0);
  assert.equal(clip(source, coneAt(0, 0, 10)).stats.cacheHit, true);
  assert.notDeepEqual(
    clipLineToCone(points, coneAt(0, 0, 10)),
    result.geometry.coordinates,
  );
});

test("render cone pads the viewport and retains the numerical limb margin", () => {
  const state = { width: 400, height: 300, scale: 360, rotation: [0, 0, 0] };
  const cone = orthographicViewCone(state);
  const padded = renderLineCone(state, cone);
  assert.ok(Math.sin(padded.viewRadius) * state.scale >= 254);
  assert.ok(renderLineCone({ ...state, scale: 120 }).viewRadius > Math.PI / 2);
  assert.equal(cone.viewRadius, Math.asin(250 / 360));
});
