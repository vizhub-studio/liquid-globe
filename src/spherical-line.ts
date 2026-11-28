import type { Geometry, Position } from "./types.js";
import type { UnitVector } from "./spherical-geometry.js";
import { isCapVisible, lonLatToVec } from "./spherical-cull.js";
import type { SphericalCap, SphericalViewCone } from "./spherical-cull.js";

type LineGeometry = Extract<
  Geometry,
  { type: "LineString" | "MultiLineString" }
>;
const EPS = 1e-12;
const TAU = 2 * Math.PI;
const dot = (a: UnitVector, b: UnitVector) =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const clamp = (x: number) => Math.max(-1, Math.min(1, x));
const cross = (a: UnitVector, b: UnitVector): UnitVector => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const angle = (a: UnitVector, b: UnitVector) =>
  Math.atan2(Math.hypot(...cross(a, b)), dot(a, b));
const unit = (a: UnitVector): UnitVector => {
  const length = Math.hypot(...a);
  return [a[0] / length, a[1] / length, a[2] / length];
};
const center = (cap: SphericalCap): UnitVector => [cap.cx, cap.cy, cap.cz];
const capAt = (v: UnitVector, radiusRad: number): SphericalCap => ({
  cx: v[0],
  cy: v[1],
  cz: v[2],
  radiusRad: Math.min(Math.PI, radiusRad + EPS),
});
const fullCap = (): SphericalCap => capAt([1, 0, 0], Math.PI);
const view = (cone: SphericalViewCone): UnitVector => [
  cone.vx,
  cone.vy,
  cone.vz,
];
const visibleCap = (cap: SphericalCap, cone: SphericalViewCone) =>
  isCapVisible(cap, { ...cone, viewRadius: cone.viewRadius + EPS });
const contained = (cap: SphericalCap, cone: SphericalViewCone) =>
  angle(center(cap), view(cone)) + cap.radiusRad <= cone.viewRadius - EPS;

// The minor great-circle arc can cross the cone even if both endpoints are outside.
// Near-antipodal arcs have no uniquely stable tangent: keep them for D3.
function arcInterval(
  a: UnitVector,
  b: UnitVector,
  cone: SphericalViewCone,
): { start: number; end: number; length: number; tangent?: UnitVector } | null {
  const normal = cross(a, b);
  const length = angle(a, b);
  if (Math.hypot(...normal) < EPS) {
    if (dot(a, b) < 0 || dot(a, view(cone)) >= Math.cos(cone.viewRadius) - EPS)
      return { start: 0, end: length, length };
    return null;
  }
  const tangent = cross(unit(normal), a);
  const x = dot(a, view(cone)),
    y = dot(tangent, view(cone));
  const amplitude = Math.hypot(x, y);
  const threshold = Math.cos(cone.viewRadius) - EPS;
  if (amplitude < EPS)
    return threshold <= EPS ? { start: 0, end: length, length, tangent } : null;
  if (threshold > amplitude) return null;
  if (threshold <= -amplitude)
    return { start: 0, end: length, length, tangent };
  const phase = Math.atan2(y, x),
    half = Math.acos(clamp(threshold / amplitude));
  // A view cone is at most a hemisphere. Its intersection with a minor arc
  // is connected (up to numerical tolerance at the hemisphere boundary).
  let start = Infinity,
    end = -Infinity;
  for (const shift of [-TAU, 0, TAU]) {
    const lo = Math.max(0, phase + shift - half);
    const hi = Math.min(length, phase + shift + half);
    if (lo <= hi) {
      start = Math.min(start, lo);
      end = Math.max(end, hi);
    }
  }
  return start <= end ? { start, end, length, tangent } : null;
}

export function edgeIntersectsCone(
  a: UnitVector,
  b: UnitVector,
  cone: SphericalViewCone,
): boolean {
  return arcInterval(a, b, cone) !== null;
}

function pointAt(a: UnitVector, tangent: UnitVector, t: number): Position {
  const x = a[0] * Math.cos(t) + tangent[0] * Math.sin(t);
  const y = a[1] * Math.cos(t) + tangent[1] * Math.sin(t);
  const z = a[2] * Math.cos(t) + tangent[2] * Math.sin(t);
  return [
    (Math.atan2(y, x) * 180) / Math.PI,
    (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI,
  ];
}

interface Node {
  start: number;
  end: number;
  cap: SphericalCap;
  left?: Node;
  right?: Node;
}
interface IndexedLine {
  points: Position[];
  vectors: UnitVector[];
  root: Node;
}
function mergeCaps(a: SphericalCap, b: SphericalCap): SphericalCap {
  if (a.radiusRad >= Math.PI || b.radiusRad >= Math.PI) return fullCap();
  const av = center(a),
    bv = center(b);
  const sum: UnitVector = [av[0] + bv[0], av[1] + bv[1], av[2] + bv[2]];
  if (Math.hypot(...sum) < EPS) return fullCap();
  const v = unit(sum);
  return capAt(
    v,
    Math.max(angle(v, av) + a.radiusRad, angle(v, bv) + b.radiusRad),
  );
}
function leafCap(
  vectors: UnitVector[],
  start: number,
  end: number,
): SphericalCap {
  const v = vectors[start]!;
  // A cap smaller than a hemisphere is geodesically convex. Otherwise
  // fail open: endpoint containment alone cannot bound a great-circle arc.
  let radius = 0;
  for (let i = start + 1; i <= end; i++)
    radius = Math.max(radius, angle(v, vectors[i]!));
  return radius < Math.PI / 2 - EPS ? capAt(v, radius) : fullCap();
}
function buildNode(vectors: UnitVector[], start: number, end: number): Node {
  if (end - start <= 32)
    return { start, end, cap: leafCap(vectors, start, end) };
  const mid = (start + end) >>> 1;
  const left = buildNode(vectors, start, mid),
    right = buildNode(vectors, mid, end);
  return { start, end, left, right, cap: mergeCaps(left.cap, right.cap) };
}
export interface SphericalLineStats {
  sourceVertices: number;
  submittedVertices: number;
  sourceSegments: number;
  rejectedSegments: number;
  clippedSegments: number;
  visitedNodes: number;
  rejectedLines: number;
  cacheHit: boolean;
}
export interface SphericalLineResult {
  geometry: { type: "MultiLineString"; coordinates: Position[][] };
  stats: SphericalLineStats;
}
interface Index {
  lines: IndexedLine[];
  sourceVertices: number;
  sourceSegments: number;
  lastCone?: SphericalViewCone;
  lastResult?: SphericalLineResult;
}

// Geometry frames are immutable. Weak keys permit eviction with the LOD cache.
// Only camera-independent vectors and cap trees persist across view changes.
export function createSphericalLineClipper({ preserveSegments = false } = {}) {
  const indexes = new WeakMap<LineGeometry, Index>();
  return (
    geometry: LineGeometry,
    cone: SphericalViewCone,
  ): SphericalLineResult => {
    let index = indexes.get(geometry);
    if (!index) {
      const lines = (
        geometry.type === "LineString"
          ? [geometry.coordinates]
          : geometry.coordinates
      )
        .filter((points) => points.length >= 2)
        .map((points) => {
          const vectors = points.map(([lon, lat]) => lonLatToVec(lon, lat));
          return {
            points,
            vectors,
            root: buildNode(vectors, 0, vectors.length - 1),
          };
        });
      index = {
        lines,
        sourceVertices: lines.reduce((n, line) => n + line.points.length, 0),
        sourceSegments: lines.reduce(
          (n, line) => n + line.points.length - 1,
          0,
        ),
      };
      indexes.set(geometry, index);
    }
    const prev = index.lastCone;
    if (
      prev &&
      index.lastResult &&
      prev.vx === cone.vx &&
      prev.vy === cone.vy &&
      prev.vz === cone.vz &&
      prev.viewRadius === cone.viewRadius
    )
      return {
        ...index.lastResult,
        stats: { ...index.lastResult.stats, cacheHit: true },
      };
    const stats: SphericalLineStats = {
      sourceVertices: index.sourceVertices,
      sourceSegments: index.sourceSegments,
      submittedVertices: 0,
      rejectedSegments: 0,
      clippedSegments: 0,
      visitedNodes: 0,
      rejectedLines: 0,
      cacheHit: false,
    };
    const coordinates: Position[][] = [];
    for (const { points, vectors, root } of index.lines) {
      let current: Position[] | undefined;
      const append = (part: Position[]) => {
        if (current && current.at(-1) === part[0]) {
          for (let i = 1; i < part.length; i++) current.push(part[i]!);
        } else {
          current = part.slice();
          coordinates.push(current);
        }
      };
      const visit = (node: Node) => {
        stats.visitedNodes++;
        if (!visibleCap(node.cap, cone)) {
          stats.rejectedSegments += node.end - node.start;
          if (node === root) stats.rejectedLines++;
          current = undefined;
          return;
        }
        if (contained(node.cap, cone)) {
          append(points.slice(node.start, node.end + 1));
          return;
        }
        if (node.left && node.right) {
          visit(node.left);
          visit(node.right);
          return;
        }
        for (let i = node.start; i < node.end; i++) {
          const a = vectors[i]!,
            b = vectors[i + 1]!;
          const interval = arcInterval(a, b, cone);
          if (!interval) {
            stats.rejectedSegments++;
            current = undefined;
            continue;
          }
          // Rendering consumers need the original endpoints: changing them
          // changes D3's adaptive resampling and the rasterized stroke.
          if (preserveSegments) {
            append([points[i]!, points[i + 1]!]);
            continue;
          }
          const { start, end, length, tangent } = interval;
          const atStart = start <= EPS,
            atEnd = length - end <= EPS;
          if (!atStart || !atEnd) stats.clippedSegments++;
          const first =
            atStart || !tangent ? points[i]! : pointAt(a, tangent, start);
          const last =
            atEnd || !tangent ? points[i + 1]! : pointAt(a, tangent, end);
          append([first, last]);
          if (!atEnd) current = undefined;
        }
      };
      visit(root);
    }
    stats.submittedVertices = coordinates.reduce(
      (n, line) => n + line.length,
      0,
    );
    const result: SphericalLineResult = {
      geometry: { type: "MultiLineString", coordinates },
      stats,
    };
    index.lastCone = { ...cone };
    index.lastResult = result;
    return result;
  };
}

export function clipLineToCone(
  coordinates: Position[],
  cone: SphericalViewCone,
): Position[][] {
  return createSphericalLineClipper()({ type: "LineString", coordinates }, cone)
    .geometry.coordinates;
}
