import {
  runSync,
  runCooperative,
  type CooperativeOptions,
  type Work,
} from "./cooperative.js";
import { assertBounds } from "./geometry.js";
import { buildPlanarTopologySteps } from "./topology.js";
import { buildSparseQuadtreeSteps } from "./quadtree.js";
import { createSpatialIndex } from "./spatial-index.js";
import { buildArcTreeSteps, reconstructFeatureSteps } from "./reconstruct.js";
import type {
  FeatureCollection,
  QueryOptions,
  QueryResult,
  SparseQuadtree,
  Topology,
} from "./types.js";
import type { BlgTree } from "./blg.js";

interface PreparedPlanar {
  topology: Topology;
  quadtree: SparseQuadtree;
  arcTrees: BlgTree[];
}
function* preparePlanar(
  input: FeatureCollection,
  maxLevel: number,
): Work<PreparedPlanar> {
  yield { stage: "Construct topology" };
  const topology = yield* buildPlanarTopologySteps(input);
  const quadtree = yield* buildSparseQuadtreeSteps(
    topology.vertices,
    topology.bounds,
    maxLevel,
  );
  const arcTrees = yield* buildArcTreeSteps(
    topology.arcs,
    quadtree.levelByVertexId,
    topology.vertices.map((v) => v.critical),
  );
  return { topology, quadtree, arcTrees };
}

export class LiquidGlobeDataset {
  readonly topology: Topology;
  readonly quadtree: SparseQuadtree;
  readonly arcTrees: readonly BlgTree[];
  private readonly featureIndex: ReturnType<typeof createSpatialIndex<number>>;
  private readonly validityCache = new Map<number, boolean>();
  private constructor(
    input: FeatureCollection,
    { maxLevel = 20 }: { maxLevel?: number } = {},
    prepared?: PreparedPlanar,
  ) {
    const state = prepared ?? runSync(preparePlanar(input, maxLevel));
    this.topology = state.topology;
    this.quadtree = state.quadtree;
    this.arcTrees = state.arcTrees;
    this.featureIndex = createSpatialIndex(
      this.topology.features.map((f, i) => ({ bounds: f.bounds, value: i })),
    );
  }
  static async create(
    input: FeatureCollection,
    options: { maxLevel?: number } & CooperativeOptions = {},
  ): Promise<LiquidGlobeDataset> {
    const prepared = await runCooperative(
      preparePlanar(input, options.maxLevel ?? 20),
      options,
    );
    options.signal?.throwIfAborted();
    return new LiquidGlobeDataset(input, options, prepared);
  }
  /** @internal Synchronous reference for algorithm parity tests. */
  static createSync(
    input: FeatureCollection,
    options?: { maxLevel?: number },
  ): LiquidGlobeDataset {
    return new LiquidGlobeDataset(input, options);
  }
  /** @internal Synchronous reference for algorithm parity tests. */
  querySync(options: QueryOptions = {}): QueryResult {
    return runSync(this.querySteps(options));
  }
  query(options: QueryOptions & CooperativeOptions = {}): Promise<QueryResult> {
    return runCooperative(this.querySteps(options), options);
  }
  private *querySteps(options: QueryOptions): Work<QueryResult> {
    const level = options.level ?? this.quadtree.maxLevel - 1;
    if (!Number.isFinite(level) || level < 0 || level >= this.quadtree.maxLevel)
      throw new Error("Invalid query level");
    if (options.bounds) assertBounds(options.bounds);
    const selected = options.bounds
      ? this.featureIndex.query(options.bounds)
      : this.topology.features.map((_, i) => i);
    const coords = (id: number) => {
      const v = this.topology.vertices[id];
      return v ? ([v.x, v.y] as const) : undefined;
    };
    let globallyInvalid = false;
    if (options.validate !== false) {
      const cached = this.validityCache.get(level);
      if (cached !== undefined) globallyInvalid = !cached;
      else {
        // Viewport-independent decision: shared boundaries must render consistently
        // even when two viewports select different subsets of features.
        for (const f of this.topology.features) {
          const result = yield* reconstructFeatureSteps(
            f,
            this.topology.arcs,
            this.arcTrees,
            level,
            coords,
          );
          if (!result.valid) {
            globallyInvalid = true;
            break;
          }
        }
        this.validityCache.set(level, !globallyInvalid);
      }
    }
    let total = 0;
    const results: FeatureCollection["features"] = [];
    for (const i of selected) {
      const r = yield* reconstructFeatureSteps(
        this.topology.features[i]!,
        this.topology.arcs,
        this.arcTrees,
        globallyInvalid ? Infinity : level,
        coords,
      );
      total += r.selectedVertices;
      results.push(r.feature);
    }
    return {
      geojson: { type: "FeatureCollection", features: results },
      level,
      valid: !globallyInvalid,
      usedFallback: globallyInvalid,
      selectedFeatures: results.length,
      selectedVertices: total,
    };
  }
}
/** @internal Synchronous reference for algorithm parity tests. */
export function buildLiquidGlobeSync(
  input: FeatureCollection,
  options?: { maxLevel?: number },
): LiquidGlobeDataset {
  return LiquidGlobeDataset.createSync(input, options);
}

/** Cooperative construction using the same topology and priority algorithms. */
export async function buildLiquidGlobe(
  input: FeatureCollection,
  options: { maxLevel?: number } & CooperativeOptions = {},
): Promise<LiquidGlobeDataset> {
  return LiquidGlobeDataset.create(input, options);
}
