# Usage and API guide

## Progressive planar loading

```js
import {
  exportPartitions,
  LiquidGlobeSession,
  LiquidGlobeLoader,
  fetchFromBundle,
} from "liquid-globe";

const bundle = exportPartitions(dataset, { fileDepth: 3 });
const session = new LiquidGlobeSession(bundle.manifest);
const loader = new LiquidGlobeLoader(session, fetchFromBundle(bundle), {
  concurrency: 4,
  cacheBytes: 1024 * 1024,
});

const frame = await loader.loadLatest({ level: 4 });
console.log(frame.geojson, frame.complete, frame.usedFallback);
```

Replace `fetchFromBundle` with an async function accepting a partition key and
`{ signal }` to retrieve bytes from your own transport. The session validates
partition checksums, sizes and records before ingestion. A new latest-view
request cancels the preceding one. Partial session queries report incomplete
or omitted features until required partitions arrive.

The raw-byte cache does not evict parsed session vertices. The planner is
conservative: it may request partitions outside the viewport to reconstruct
segments that cross it. No production HTTP/CDN client is bundled.

## Spherical geometry and D3

Use the distinct spherical engine for longitude/latitude coordinates in
degrees with D3 spherical winding (clockwise small polygon interiors).
The following example assumes a TopoJSON atlas is already loaded:

```js
import {
  buildSphericalLiquidGlobe,
  importSphericalTopoJSON,
} from "liquid-globe";

const countries = importSphericalTopoJSON(atlas, "countries");
const globe = await buildSphericalLiquidGlobe(countries, { maxLevel: 20 });
const { geojson, valid, promotedArcs } = await globe.query({ level: 8.5 });
// Supply geojson to your D3 geoPath renderer.
```

Spherical queries reconstruct global geometry in memory. Fractional detail uses
stable vertex-ID hashing for nominal priorities and topology-safe preprocessing
for corrected activation thresholds, without query-time promotion. They do not support
planar viewport bounds, v1 partition serialization or network streaming.
They may reject inputs that cannot be validated in the reference hemisphere
chart. See [spherical semantics](https://github.com/vizhub-studio/liquid-globe/blob/main/docs/SPHERICAL.md).

### Spherical visibility and clipping

The geometry library also provides renderer-independent visibility helpers:

```ts
import {
  lonLatVector,
  computeFeatureCaps,
  filterSphericalFeatures,
  clipWindow,
  clipToWindow,
} from "liquid-globe";

const [x, y, z] = lonLatVector([10, 45]);
const window = clipWindow(x, y, z, Math.PI / 12);
const caps = computeFeatureCaps(countries);
const visible = filterSphericalFeatures(countries, window, caps);
const { geojson, stats } = clipToWindow(visible, window);
```

Centers are unit vectors and angular radii are in radians. Clipping
windows support radii from zero up to (but excluding) a hemisphere;
nondegenerate polygon output requires a positive radius. The input uses
D3 spherical winding and minor great-circle arcs. Clipping accepts only
Polygon and MultiPolygon feature collections; culling conservatively
keeps line geometry. Supplied caps must correspond to the features in
order and conservatively bound their current geometry. Caps are based on
vertices with a fixed margin; they are not certified bounds for arbitrary
large-interior or malformed spherical polygons. Boundary walks approximate
small circles by great-circle segments, and the existing polygon
reconstruction is not a general-purpose topology-preserving intersection
operation. The functions do not mutate inputs, but can reuse input
features and rings by reference. Treat those as immutable. Statistics
report output features, vertices, ring outcomes and classified positions.

These are post-query rendering helpers, not viewport-aware spherical
reconstruction or network streaming. Camera projection, padded-window
caching and D3 rendering remain application concerns.

## CLI

After installing the package, run its executable with
`npx --no-install liquid-globe` (or use `node bin/liquid-globe.mjs` from a built checkout):

```sh
npx --no-install liquid-globe build countries.geojson countries.bundle --max-level 20 --file-depth 4
npx --no-install liquid-globe inspect countries.bundle
npx --no-install liquid-globe validate countries.bundle
npx --no-install liquid-globe query countries.bundle --level 10 --output simplified.geojson
npx --no-install liquid-globe benchmark countries.geojson --iterations 3
```

The CLI currently operates on planar coordinates. Query output and build
directories must not already exist. See [CLI and format policy](https://github.com/vizhub-studio/liquid-globe/blob/main/docs/CLI.md)
for input restrictions, bounds, exit codes and static staging.

## Public API guide

| API                                                                                   | Purpose                                                          |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `buildLiquidGlobe`, `LiquidGlobeDataset`                                              | Build planar multiresolution geometry and query by detail/bounds |
| `buildSphericalLiquidGlobe`, `SphericalLiquidGlobeDataset`, `importSphericalTopoJSON` | In-memory D3-style geographic reconstruction                     |
| `importGeoJSON`, `exportGeoJSON`, `importTopoJSON`, `exportTopoJSON`                  | Planar geographic interchange                                    |
| `exportPartitions`, `validateManifest`, `MANIFEST_VERSION`                            | Versioned planar artifacts                                       |
| `LiquidGlobeSession`, `LiquidGlobeLoader`, `fetchFromBundle`                          | Partial reconstruction and injected async delivery               |
| `ProgressiveMap`, `attachMapLibre`, `mapLibreBounds`                                  | Renderer-independent orchestration and MapLibre integration      |
| `buildTopology`, `buildSparseQuadtree`, `buildBlgTree`, `createSpatialIndex`          | Lower-level algorithm building blocks                            |

See the [export list](https://github.com/vizhub-studio/liquid-globe/blob/main/src/index.ts)
and included TypeScript declarations for complete signatures and utilities.

## Detailed API reference

The package exports its public API from `src/index.ts` and ships declarations
with the build. The signatures below describe the stable development-preview
surface; TypeScript is the authoritative source for exact structural types.

### Core planar dataset

```ts
buildLiquidGlobe(
  input: FeatureCollection,
  options?: { maxLevel?: number },
): Promise<LiquidGlobeDataset>

dataset.query(options?: {
  level?: number;
  bounds?: Bounds;
  validate?: boolean;
}): Promise<QueryResult>
```

Create datasets through the async build functions or their async class `create` methods; direct dataset constructors are private. `LiquidGlobeDataset` exposes `topology`, `quadtree`, and `arcTrees` for
inspection. `QueryResult` contains `geojson`, the requested `level`, `valid`,
`usedFallback`, `selectedFeatures`, and `selectedVertices`. `level` ranges
from `0` through `maxLevel - 1`; the default is the finest level. `bounds`
selects features by intersecting feature bounds and does not clip geometry.
Set `validate: false` only when the caller accepts unvalidated reconstructed
geometry.

The public planar model includes `Position`, `Bounds`, `Geometry`, `Feature`,
`FeatureCollection`, `Topology`, `TopologyFeature`, `Arc`, `TopologyPath`,
`Vertex`, `SparseQuadtree`, `QueryOptions`, and `QueryResult`. Supported
geometries are `Polygon`, `MultiPolygon`, `LineString`, and
`MultiLineString`.

### Topology, priorities, and geometry helpers

- `buildTopology(collection)` deduplicates exact coordinates, shared arcs, and
  feature metadata.
- `buildSparseQuadtree(vertices, bounds, maxLevel)`, `cellKey(level, i, j)`,
  and `cellAddress(key)` expose deterministic sparse spatial priorities.
- `buildBlgTree(levels)`, `selectBlgPositions(tree, maxLevel)`, and
  `assertBlgInvariants(tree)` expose the ordered vertex-selection structure.
- `createSpatialIndex(items)` builds a packed bounds index whose `query(bounds)`
  returns matching values.
- `boundsOf(points)`, `intersects(a, b)`, `simpleClosedRing(ring)`,
  `segmentsIntersect(a, b, c, d)`, `pointInRing(point, ring)`, and
  `validPolygon(rings)` provide the reference planar predicates.

These lower-level functions are useful for diagnostics, custom pipelines, and
tests. They enforce the same finite-coordinate and exact-coordinate policies as
the dataset builder.

### GeoJSON and TopoJSON

- `importGeoJSON(input)` validates and normalizes a GeoJSON
  `FeatureCollection` or `Feature`.
- `exportGeoJSON(collection)` returns a serializable GeoJSON collection.
- `importTopoJSON(input)` decodes unquantized or quantized TopoJSON into a
  feature collection.
- `exportTopoJSON(collection)` writes unquantized TopoJSON with shared arcs.
- `decodeTopoJSON(input, objectName, position?)` decodes one named TopoJSON
  object with an optional coordinate normalizer.

`TopoJSONTopology` is exported for typed adapter integration. TopoJSON arc
references use standard zero-based indices and bitwise-complement reversal.
Feature IDs and properties are preserved by the adapters; the core normalizes
missing IDs and null properties during topology construction.

### Partitioned artifacts and progressive loading

```ts
exportPartitions(dataset, options?: { fileDepth?: number }): PartitionBundle
encodePartition(records): Uint8Array
decodePartition(bytes, maxRecords?): PartitionRecord[]
validateManifest(input): LiquidGlobeManifest
```

`exportPartitions` returns a manifest and `Map<string, Uint8Array>` containing
deterministic LGLB v1 partitions. `checksum(bytes)` computes the non-authenticating
FNV-1a corruption check. `requiredPartitionKeys(manifest, level)` returns all
partitions needed for a level, while `partitionsWithVerticesInBounds(manifest,
bounds)` is diagnostic vertex coverage and is not a safe request planner.
`MANIFEST_VERSION` is the current artifact version.

`LiquidGlobeSession` validates a manifest in its constructor, then accepts
partitions with `load(key, bytes)`. Its `loadedKeys`, `missingKeys(level)`, and
`query(options)` APIs report partial results through `complete`, `missingKeys`,
`omittedFeatures`, and `usedFallback`.

`LiquidGlobeLoader` wraps a session with an injected `PartitionFetcher`:

```ts
type PartitionFetcher = (
  key: string,
  context: { signal: AbortSignal },
) => Promise<Uint8Array>;

loader.ensureLevel(level, { signal? }): Promise<void>
loader.loadLatest(query?): Promise<SessionQueryResult>
loader.cancelLatest(): void
```

`LoaderOptions` limits per-request concurrency (default `4`, maximum `32`) and
the optional raw-byte LRU cache (default 16 MiB). `fetchFromBundle(bundle)`
provides an in-memory fetcher for tests and demos. Fetching, HTTP, retries,
persistent caching, and authentication remain application responsibilities.

### Progressive map client and MapLibre adapter

`ProgressiveMap` stages requests at coarse, intermediate, and target levels.
Implement `ProgressiveMapClient` with `request(query, onFrame)` and `cancel()`
when integrating another renderer. Each `MapFrame` reports the session result,
target level, whether it is final, and loaded/total partition counts.

`attachMapLibre(map, loader, options?)` connects the loader to a MapLibre-like
map interface, and `mapLibreBounds(bounds)` converts the current map bounds to
the planar query bounds. The adapter intentionally has no MapLibre runtime
dependency; `MapLibreLike` and `MapLibreAdapterOptions` describe the minimal
integration surface. See [the progressive map guide](https://github.com/vizhub-studio/liquid-globe/blob/main/docs/PROGRESSIVE-MAP.md).

### Spherical geographic API

```ts
importSphericalTopoJSON(input, objectName): FeatureCollection
buildSphericalLiquidGlobe(
  input: FeatureCollection,
  options?: { maxLevel?: number },
): Promise<SphericalLiquidGlobeDataset>
dataset.query(options?: { level?: number }): Promise<QueryResult>
```

The spherical API uses longitude/latitude degrees, D3's clockwise-small-interior
winding convention, minor great-circle arcs, and six cube-face sparse
priorities. It is intentionally separate from planar partitions and viewport
culling. Exported helpers include `canonicalLonLat`, `lonLatVector`,
`angularDistance`, `validGreatCirclePath`, `sphericalCellAddress`,
`buildSphericalPriorities`, `sphericalChart`, `projectSpherical`,
`sphericalPolygonSignature`, and `validSphericalPolygon`. Supporting types are
`UnitVector`, `CubeFace`, `SphericalCell`, `SphericalPriorities`,
`SphericalChart`, `SphericalPolygonSignature`, and `SphericalQueryOptions`.
Spherical queries support fractional levels. Preprocessing validates descending
vertex-removal batches on a conservative tenth-level grid, retaining unsafe
vertices at level zero. `activationLevels` exposes the corrected thresholds;
`retainedVertices` counts rejected removals. The legacy `promotedArcs` query
field is always zero. `valid: false` indicates a reconstruction invariant
failure, not a request for a finer level. No global full-detail fallback is applied. See [spherical semantics](https://github.com/vizhub-studio/liquid-globe/blob/main/docs/SPHERICAL.md) for winding,
poles, seams, charts, and topology junctions.

Spherical reconstruction applies three additional safeguards:

- vertices shared by three or more feature IDs are critical, preserving
  multi-shape junctions and shared topology;
- a vertex is promoted to critical when its removal would reverse a ring's
  projected winding, collapse its area, or make a small ring fail the spherical
  validity predicate;
- closed rings that would reconstruct with fewer than three distinct vertices
  are restored from their source path rather than emitted as degenerate rings.

These safeguards and topology-safe preprocessing preserve shared-arc identity
without promoting the query to a finer level. The globe demo separately isolates malformed
source features, so one invalid atlas feature does not force its whole
coordinate-connected component to full detail.

### Async computation and cancellation

The canonical build and query methods accept `CooperativeOptions` alongside their existing options. For example:

```js
const controller = new AbortController();
const dataset = await buildLiquidGlobe(source, {
  signal: controller.signal,
  onProgress: ({ stage, completed, total }) =>
    console.log(stage, completed, total),
  sliceMs: 4,
});
const frame = await dataset.query({ level: 5, signal: controller.signal });
```

Use `AbortController.abort()` to cancel pending work. `onSlice` reports measured computation time, excluding time waiting for the next task. The time target is cooperative, not a hard bound. Session queries observe a consistent snapshot of loaded vertices. Accessors, low-level geometry helpers, session construction, and atomic partition ingestion remain synchronous. Internal non-yielding references are not part of the package's TypeScript API.
