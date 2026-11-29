import {
  runSync,
  runCooperative,
  type Work,
  type CooperativeOptions,
} from "./cooperative.js";
import { buildTopologyWithPolicy, buildTopologySteps } from "./topology.js";
import { decodeTopoJSON } from "./adapters.js";
import {
  reconstructFeature,
  reconstructFeatureSteps,
  type CollapsedRingPolicy,
} from "./reconstruct.js";
import { stableBlgRandom } from "./blg.js";
import { buildTopologySafeArcTreeSteps } from "./spherical-preprocess.js";
import { signedArea } from "./geometry.js";
import {
  canonicalLonLat,
  buildSphericalPrioritiesSteps,
  projectSpherical,
  validGreatCirclePath,
  sphericalPolygonSignature,
  validSphericalPolygon,
} from "./spherical-geometry.js";
import type {
  SphericalPolygonSignature,
  SphericalPriorities,
} from "./spherical-geometry.js";
import type {
  FeatureCollection,
  Geometry,
  Position,
  QueryResult,
  Topology,
  Vertex,
} from "./types.js";
import type { BlgTree } from "./blg.js";

function polygons(g: Geometry): Position[][][] {
  return g.type === "Polygon"
    ? [g.coordinates]
    : g.type === "MultiPolygon"
      ? g.coordinates
      : [];
}
function lines(g: Geometry): Position[][] {
  return g.type === "LineString"
    ? [g.coordinates]
    : g.type === "MultiLineString"
      ? g.coordinates
      : [];
}
function canonicalGeometry(g: Geometry): Geometry {
  switch (g.type) {
    case "LineString":
      return { type: g.type, coordinates: g.coordinates.map(canonicalLonLat) };
    case "MultiLineString":
      return {
        type: g.type,
        coordinates: g.coordinates.map((p) => p.map(canonicalLonLat)),
      };
    case "Polygon":
      return {
        type: g.type,
        coordinates: g.coordinates.map((p) => p.map(canonicalLonLat)),
      };
    case "MultiPolygon":
      return {
        type: g.type,
        coordinates: g.coordinates.map((p) =>
          p.map((r) => r.map(canonicalLonLat)),
        ),
      };
    default:
      throw new Error("Unsupported spherical geometry");
  }
}
function sourceGeometry(input: FeatureCollection): FeatureCollection {
  if (
    input?.type !== "FeatureCollection" ||
    !Array.isArray(input.features) ||
    !input.features.length
  )
    throw new Error("Expected nonempty geographic FeatureCollection");
  return {
    type: "FeatureCollection",
    features: input.features.map((f) => {
      if (f?.type !== "Feature" || !f.geometry)
        throw new Error("Expected geographic feature");
      return {
        ...f,
        properties: f.properties === null ? null : { ...f.properties },
        geometry: canonicalGeometry(f.geometry),
      };
    }),
  };
}
function topology(input: FeatureCollection): Topology {
  return buildTopologyWithPolicy(input, {
    position: canonicalLonLat,
    ring: (r) => validSphericalPolygon([[...r]]),
    polygon: (r) => validSphericalPolygon(r),
    line: validGreatCirclePath,
  });
}
function preserveSphericalValidity(
  topology: Topology,
  source: FeatureCollection,
  signatures: SphericalPolygonSignature[][],
) {
  const vertexByPosition = new Map(
    topology.vertices.map((v) => [
      JSON.stringify(canonicalLonLat([v.x, v.y])),
      v,
    ]),
  );
  source.features.forEach((feature, featureIndex) => {
    polygons(feature.geometry).forEach((rings, polygonIndex) => {
      rings.forEach((ring, ringIndex) => {
        const ids = ring
          .slice(0, -1)
          .map((p) => vertexByPosition.get(JSON.stringify(p))?.id);
        const projected = ring.map((p) =>
            projectSpherical(p, signatures[featureIndex]![polygonIndex]!.chart),
          ),
          area = signedArea(projected),
          sourceSign =
            signatures[featureIndex]![polygonIndex]!.signs[ringIndex]!;
        ids.forEach((id, i) => {
          if (id === undefined) return;
          const previous =
              projected[(i + projected.length - 2) % (projected.length - 1)]!,
            current = projected[i]!,
            next = projected[(i + 1) % (projected.length - 1)]!,
            removed =
              current[0] * next[1] -
              current[1] * next[0] -
              (previous[0] * current[1] - previous[1] * current[0]) +
              (previous[0] * next[1] - previous[1] * next[0]),
            candidateArea = area - removed / 2;
          let invalidCandidate = false;
          if (ring.length <= 32) {
            const points = [...ring.slice(0, i), ...ring.slice(i + 1, -1)],
              candidate = [...points, points[0]!],
              candidateRings = rings.map((r, j) =>
                j === ringIndex ? candidate : r,
              );
            invalidCandidate = !validSphericalPolygon(
              candidateRings,
              signatures[featureIndex]?.[polygonIndex],
            );
          }
          if (
            ring.length <= 4 ||
            Math.sign(candidateArea) !== sourceSign ||
            candidateArea === 0 ||
            invalidCandidate
          )
            topology.vertices[id]!.critical = true;
        });
      });
    });
  });
}
/** Explicit geographic import: decode only the selected object and validate minor arcs. */
export function importSphericalTopoJSON(
  input: unknown,
  objectName: string,
): FeatureCollection {
  const decoded = sourceGeometry(
    decodeTopoJSON(input, objectName, canonicalLonLat),
  );
  for (const f of decoded.features)
    for (const p of polygons(f.geometry)) sphericalPolygonSignature(p);
  topology(decoded);
  return decoded;
}
export interface SphericalQueryOptions {
  level?: number;
  /**
   * "restore" (default) keeps every polygon. "drop" hides each polygon (and
   * hole) whose ring has fewer than 3 distinct quadtree-activated vertices at
   * the query level, except for explicitly retained polygon exteriors.
   */
  collapsedRingPolicy?: CollapsedRingPolicy;
}
export interface SphericalInterruptOptions
  extends SphericalQueryOptions, CooperativeOptions {
  shouldAbort?: () => boolean;
  yieldTurn?: () => Promise<void>;
  sliceMs?: number;
}
type Run = ReturnType<typeof reconstructFeature>;
/** Per feature: path indices hidden at the nominal level, and the signature of each visible polygon. */
interface Visibility {
  hidden: (Set<number> | undefined)[];
  signatures: SphericalPolygonSignature[][];
  hiddenPolygons: number;
}
const ACTIVATION_EPSILON = 1e-9;
/**
 * Level at which a vertex becomes selected in its arc's BLG tree. Selection at
 * level L is `level <= floor(L)` or, for the next level, `random >= 1 - frac`,
 * i.e. L >= level - random: a stable per-vertex threshold, so selections nest.
 */
function activationLevel(level: number, random: number): number {
  return level === 0
    ? 0
    : level - random + (random === 1 ? ACTIVATION_EPSILON : 0);
}
/** Optional preprocessing policy for explicitly retained polygon exteriors. */
export interface SphericalBuildOptions {
  maxLevel?: number;
  /**
   * Reuse the built topology and grow maxLevel on an explicit quadtree capacity
   * failure, up to the supported maximum. Defaults to false so callers still
   * observe the explicit failure.
   */
  escalateCapacity?: boolean;
  /** Feature ID to source polygon index; only the selected exterior is visible at level zero. */
  alwaysVisiblePolygons?: ReadonlyMap<string, number>;
}
interface PreparedSpherical {
  source: FeatureCollection;
  signatures: SphericalPolygonSignature[][];
  topology: Topology;
  priorities: SphericalPriorities;
  prepared: {
    trees: BlgTree[];
    activationLevels: number[];
    retainedVertices: number;
  };
}
function* buildSphericalPrioritiesWithEscalation(
  vertices: readonly Vertex[],
  maxLevel: number,
  escalateCapacity: boolean,
): Work<SphericalPriorities> {
  for (let level = maxLevel; ; level++) {
    try {
      return yield* buildSphericalPrioritiesSteps(vertices, level);
    } catch (error) {
      const message = String((error as Error)?.message ?? error);
      if (
        !escalateCapacity ||
        !message.includes("capacity exceeded") ||
        level >= 26
      )
        throw error;
      yield {
        stage: "Increase regional resolution",
        completed: level - maxLevel + 1,
        total: 26 - maxLevel,
      };
    }
  }
}
function* prepareSpherical(
  input: FeatureCollection,
  maxLevel: number,
  escalateCapacity = false,
): Work<PreparedSpherical> {
  yield { stage: "Normalize geometry" };
  const source = sourceGeometry(input);
  const signatures: SphericalPolygonSignature[][] = [];
  for (const f of source.features) {
    if (signatures.length % 32 === 0)
      yield {
        stage: "Validate source",
        completed: signatures.length,
        total: source.features.length,
      };
    signatures.push(
      polygons(f.geometry).map((p) => sphericalPolygonSignature(p)),
    );
  }
  yield { stage: "Construct topology" };
  const topology = yield* buildTopologySteps(source, {
    position: canonicalLonLat,
    ring: (r) => validSphericalPolygon([[...r]]),
    polygon: (r) => validSphericalPolygon(r),
    line: validGreatCirclePath,
  });
  yield { stage: "Preserve spherical validity" };
  preserveSphericalValidity(topology, source, signatures);
  const priorities = yield* buildSphericalPrioritiesWithEscalation(
    topology.vertices,
    maxLevel,
    escalateCapacity,
  );
  const prepared = yield* buildTopologySafeArcTreeSteps(
    topology,
    topology.vertices.map((v) =>
      activationLevel(
        priorities.levelByVertexId[v.id]!,
        v.critical ? 1 : stableBlgRandom(v.id),
      ),
    ),
    signatures,
  );
  return { source, signatures, topology, priorities, prepared };
}
/** Geographic in-memory dataset. No planar viewport index or v1 partition serialization. */
export class SphericalLiquidGlobeDataset {
  readonly coordinateMode = "spherical-d3" as const;
  readonly topology: Topology;
  readonly priorities: SphericalPriorities;
  readonly arcTrees: readonly BlgTree[];
  /** Corrected global vertex thresholds, independent of query order. */
  readonly activationLevels: readonly number[];
  /** Vertices retained at all levels because a removal failed validation. */
  readonly retainedVertices: number;
  /**
   * Per feature and path: the lowest level at which the closed ring has 3
   * distinct vertices activated by the sparse quadtree (the third-smallest
   * vertex activation level), or Infinity when it never does. Open paths and
   * explicitly retained exteriors are 0.
   */
  readonly ringActivation: readonly (readonly number[])[];
  private readonly source: FeatureCollection;
  private readonly signatures: SphericalPolygonSignature[][];
  private constructor(
    input: FeatureCollection,
    {
      maxLevel = 20,
      escalateCapacity = false,
      alwaysVisiblePolygons,
    }: SphericalBuildOptions = {},
    prepared?: PreparedSpherical,
  ) {
    const state =
      prepared ?? runSync(prepareSpherical(input, maxLevel, escalateCapacity));
    this.source = state.source;
    this.signatures = state.signatures;
    this.topology = state.topology;
    this.priorities = state.priorities;
    this.arcTrees = state.prepared.trees;
    this.activationLevels = state.prepared.activationLevels;
    this.retainedVertices = state.prepared.retainedVertices;
    this.ringActivation = this.topology.features.map((f) => {
      const polygon = alwaysVisiblePolygons?.get(f.id);
      const exterior =
        polygon !== undefined &&
        (f.geometryType === "Polygon" || f.geometryType === "MultiPolygon")
          ? f.groups[polygon]?.[0]
          : undefined;
      return f.paths.map((path, i) =>
        i === exterior ? 0 : this.pathActivation(path),
      );
    });
  }
  private pathActivation(path: Topology["features"][number]["paths"][number]) {
    if (!path.closed) return 0;
    // Arc endpoints are always selected (topology anchors, three per closed
    // ring), so they cannot define visibility: use each vertex's own priority.
    const best = new Map<number, number>();
    for (const ref of path.arcs)
      for (const id of this.topology.arcs[Math.abs(ref) - 1]!.vertexIds) {
        const a = activationLevel(
          this.priorities.levelByVertexId[id]!,
          this.topology.vertices[id]!.critical ? 1 : stableBlgRandom(id),
        );
        if (a < (best.get(id) ?? Infinity)) best.set(id, a);
      }
    let m1 = Infinity,
      m2 = Infinity,
      m3 = Infinity;
    for (const a of best.values()) {
      if (a < m1) [m1, m2, m3] = [a, m1, m2];
      else if (a < m2) [m2, m3] = [a, m2];
      else if (a < m3) m3 = a;
    }
    return m3;
  }
  /** Nominal-level polygon eligibility, independent of corrected vertex thresholds. */
  private visibility(level: number): Visibility {
    let hiddenPolygons = 0;
    const hidden: (Set<number> | undefined)[] = [],
      signatures: SphericalPolygonSignature[][] = [];
    this.topology.features.forEach((f, i) => {
      const act = this.ringActivation[i]!,
        source = this.signatures[i]!;
      let set: Set<number> | undefined;
      const sigs: SphericalPolygonSignature[] = [];
      if (f.geometryType === "Polygon" || f.geometryType === "MultiPolygon")
        f.groups.forEach((group, j) => {
          if (act[group[0]!]! > level) {
            (set ??= new Set()).add(group[0]!);
            hiddenPolygons++;
            return;
          }
          const shown = group.filter((p) => act[p]! <= level);
          for (const p of group)
            if (!shown.includes(p)) (set ??= new Set()).add(p);
          const sig = source[j]!;
          sigs.push(
            shown.length === group.length
              ? sig
              : {
                  chart: sig.chart,
                  signs: sig.signs.filter((_, k) => act[group[k]!]! <= level),
                },
          );
        });
      hidden.push(set);
      signatures.push(sigs);
    });
    return { hidden, signatures, hiddenPolygons };
  }
  private session(options: SphericalQueryOptions) {
    if ("bounds" in options || "validate" in options)
      throw new Error("Spherical queries require global validated retrieval");
    const level = options.level ?? this.priorities.maxLevel - 1;
    if (
      !Number.isFinite(level) ||
      level < 0 ||
      level >= this.priorities.maxLevel
    )
      throw new Error("Invalid spherical query level");
    const drop = options.collapsedRingPolicy === "drop",
      vis = drop ? this.visibility(level) : undefined,
      lookup = (id: number): Position | undefined => {
        const v = this.topology.vertices[id];
        return v ? [v.x, v.y] : undefined;
      },
      check = (i: number, r: Run) => {
        const p = polygons(r.feature.geometry).filter((g) => g.length),
          s = vis ? vis.signatures[i]! : this.signatures[i]!;
        return (
          !r.missing &&
          p.length === s.length &&
          p.every((g, j) => validSphericalPolygon(g, s[j]!)) &&
          lines(r.feature.geometry).every(validGreatCirclePath)
        );
      },
      run = (f: Topology["features"][number], i: number) =>
        reconstructFeatureSteps(
          f,
          this.topology.arcs,
          this.arcTrees,
          level,
          lookup,
          false,
          drop
            ? { collapsed: "drop", hiddenPaths: vis!.hidden[i] }
            : { collapsed: "drop" },
        );
    return { level, check, run, vis };
  }
  static async create(
    input: FeatureCollection,
    options: SphericalBuildOptions & CooperativeOptions = {},
  ): Promise<SphericalLiquidGlobeDataset> {
    const prepared = await runCooperative(
      prepareSpherical(input, options.maxLevel ?? 20, options.escalateCapacity),
      options,
    );
    options.signal?.throwIfAborted();
    return new SphericalLiquidGlobeDataset(input, options, prepared);
  }
  /** @internal Synchronous reference for algorithm parity tests. */
  static createSync(
    input: FeatureCollection,
    options?: SphericalBuildOptions,
  ): SphericalLiquidGlobeDataset {
    return new SphericalLiquidGlobeDataset(input, options);
  }
  /** @internal Synchronous reference for algorithm parity tests. */
  querySync(options: SphericalQueryOptions = {}): QueryResult {
    const s = this.session(options);
    const results = this.topology.features.map((f, i) => runSync(s.run(f, i)));
    const valid = results.every((r, i) => s.check(i, r));
    return this.formatResult(s, results, valid);
  }
  private formatResult(
    s: ReturnType<SphericalLiquidGlobeDataset["session"]>,
    results: Run[],
    valid: boolean,
  ): QueryResult {
    return {
      geojson: {
        type: "FeatureCollection",
        features: results.map((r, i) => {
          const f = this.source.features[i]!;
          return {
            type: "Feature",
            ...(f.id === undefined ? {} : { id: f.id }),
            properties: f.properties === null ? null : { ...f.properties },
            geometry: r.feature.geometry,
          };
        }),
      },
      level: s.level,
      valid,
      promotedArcs: 0,
      ...(s.vis
        ? {
            hiddenPolygons: s.vis.hiddenPolygons,
            hiddenRings: results.reduce((n, r) => n + r.hiddenRings, 0),
          }
        : {}),
      usedFallback: false,
      selectedFeatures: results.length,
      selectedVertices: results.reduce((n, r) => n + r.selectedVertices, 0),
    };
  }
  async query(
    options: SphericalQueryOptions & CooperativeOptions = {},
  ): Promise<QueryResult> {
    const result = await this.queryInterruptible(options);
    if (!result) throw new DOMException("Aborted", "AbortError");
    return result;
  }
  /** @internal Adapter for the demo's latest-view scheduler. */
  async queryInterruptible(
    options: SphericalInterruptOptions = {},
  ): Promise<QueryResult | null> {
    const {
      shouldAbort,
      yieldTurn,
      sliceMs = 4,
      signal,
      onProgress,
      onSlice,
    } = options;
    const s = this.session(options),
      features = this.topology.features;
    function* steps(): Work<QueryResult | null> {
      const results: Run[] = [];
      let valid = true;
      for (let i = 0; i < features.length; i++) {
        if (shouldAbort?.()) return null;
        const work = s.run(features[i]!, i);
        let step = work.next();
        try {
          while (!step.done) {
            if (shouldAbort?.()) return null;
            yield step.value;
            step = work.next();
          }
          results.push(step.value);
          if (!s.check(i, step.value)) valid = false;
        } finally {
          work.return(undefined as never);
        }
      }
      if (shouldAbort?.()) return null;
      return finish(results, valid);
    }
    const finish = (results: Run[], valid: boolean) =>
      this.formatResult(s, results, valid);
    return runCooperative(steps(), {
      yieldTurn,
      sliceMs,
      signal,
      onProgress,
      onSlice,
    });
  }
}
/** @internal Synchronous reference for algorithm parity tests. */
export function buildSphericalLiquidGlobeSync(
  input: FeatureCollection,
  options?: SphericalBuildOptions,
): SphericalLiquidGlobeDataset {
  return SphericalLiquidGlobeDataset.createSync(input, options);
}

/** Cooperative construction with the same deterministic preparation algorithm. */
export async function buildSphericalLiquidGlobe(
  input: FeatureCollection,
  options: SphericalBuildOptions & CooperativeOptions = {},
): Promise<SphericalLiquidGlobeDataset> {
  return SphericalLiquidGlobeDataset.create(input, options);
}
