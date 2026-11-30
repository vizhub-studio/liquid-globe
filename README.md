# Liquid Globe

**Progressive, topology-aware, multiresolution geometry for the web.**

[Live globe demo](https://vizhub-studio.github.io/liquid-globe/) · [VizHub Canvas Globe Demo](https://vizhub.com/curran/liquid-globe-test) · [npm package](https://www.npmjs.com/package/liquid-globe)

<img width="981" height="964" alt="Interactive Liquid Globe visualization" src="https://github.com/user-attachments/assets/1b54d21a-ea13-4cdf-b88c-6048b3e009dc" />

Liquid Globe builds shared geographic topology once and reconstructs geometry at different levels of detail. The TypeScript ESM core has no runtime dependencies.

- Planar geometry: viewport selection, progressive binary partitions and cancellable loading.
- Spherical geometry: fractional detail, shared boundaries, visibility culling and clipping helpers for globe renderers.
- GeoJSON/TopoJSON adapters, a planar CLI and browser demos.

## Install

Node.js 20+ for the library.

```sh
npm install liquid-globe
```

### Browser / CDN (UMD)

A UMD bundle exposes every export on a `LiquidGlobe` global:

```html
<script src="https://cdn.jsdelivr.net/npm/liquid-globe@0.1.1/dist/liquid-globe.umd.min.js"></script>
<script>
  const { buildSphericalLiquidGlobe } = LiquidGlobe;
</script>
```

In VizHub, declare it in `package.json`:

```json
{
  "dependencies": { "liquid-globe": "0.1.1" },
  "vizhub": {
    "libraries": {
      "liquid-globe": {
        "global": "LiquidGlobe",
        "path": "/dist/liquid-globe.umd.min.js"
      }
    }
  }
}
```

## Quick start: planar geometry

```js
import { buildLiquidGlobe } from "liquid-globe";

const source = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: "square",
      properties: { value: 42 },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
            [0, 0],
          ],
        ],
      },
    },
  ],
};

const dataset = await buildLiquidGlobe(source, { maxLevel: 12 });
const result = await dataset.query({ level: 4, bounds: [0, 0, 10, 10] });
console.log(result.geojson, result.usedFallback);
```

Detail levels run from 0 (coarsest) to `maxLevel - 1` (finest).
The returned feature collection can be rendered with your preferred renderer.
TypeScript users can annotate the source with the exported `FeatureCollection`
type.

The planar engine interprets coordinates as Cartesian numbers. Project or
split dateline-crossing geography upstream; use the spherical API for
great-circle globe geometry.

## Run the globe

Use Node 26 for the React/Vite demo.

```sh
git clone https://github.com/vizhub-studio/liquid-globe.git
cd liquid-globe
npm ci
npm --prefix liquid-globe-app ci
npm run dev
```

The React globe is the GitHub Pages demo. It uses version-pinned CDN geometry sources, caches downloads and regional engines, and renders eligible administrative boundaries through Liquid Globe. Spherical simplification is in-memory, not network partition streaming. The legacy globe and progressive map remain available with `npm run dev:legacy` and `npm run demo:map`.

## Documentation

- [Rename and format migration](docs/MIGRATION-FROM-QUADSTREAM.md) · [Release and deployment runbook](docs/RENAME-DEPLOYMENT-RUNBOOK.md)

- [Usage and API guide](https://github.com/vizhub-studio/liquid-globe/blob/main/docs/USAGE.md) — progressive loading, spherical examples, CLI and API signatures.
- [Architecture](https://github.com/vizhub-studio/liquid-globe/blob/main/docs/ARCHITECTURE.md) · [Algorithmic complexity](https://github.com/vizhub-studio/liquid-globe/blob/main/docs/COMPLEXITY.md)
- [Spherical geometry](https://github.com/vizhub-studio/liquid-globe/blob/main/docs/SPHERICAL.md) · [Progressive map](https://github.com/vizhub-studio/liquid-globe/blob/main/docs/PROGRESSIVE-MAP.md) · [CLI](https://github.com/vizhub-studio/liquid-globe/blob/main/docs/CLI.md)
- [React globe setup and deployment](https://github.com/vizhub-studio/liquid-globe/blob/main/liquid-globe-app/README.md) · [Globe controls and provenance](https://github.com/vizhub-studio/liquid-globe/blob/main/docs/GLOBE.md)
- [Roadmap](https://github.com/vizhub-studio/liquid-globe/blob/main/plans/PROJECT_ROADMAP.md) · [Contributing](https://github.com/vizhub-studio/liquid-globe/blob/main/CONTRIBUTING.md) · [History](https://github.com/vizhub-studio/liquid-globe/blob/main/docs/HISTORY.md)

## Geometry semantics and limitations

- Supported shapes: Polygon, MultiPolygon, LineString and MultiLineString.
  No points, nested geometry collections, 3D coordinates or nonfinite positions.
- Only exact coordinate matches establish shared borders; no approximate
  snapping or differently digitized boundary reconciliation.
- Planar bounds filter whole features; they do not clip geometry. Planar IDs
  are normalized to strings, and null properties become empty objects.
- Full-detail reconstruction retains coordinates and order subject to documented
  normalization and cyclic ring starts. Coarse BLG subsets are nested, but
  validated output may not be monotonic when a fallback occurs.
- By default, invalid planar simplified geometry triggers a global full-detail
  fallback, not independent per-feature simplification. Partial results are
  explicit; validation does not prove global cross-feature topology.
- Reference polygon validity checks are quadratic; large-scale performance,
  measured screen-space error, robust global spherical predicates and
  production resource hardening remain future work.
- Binary checksums detect accidental corruption, not malicious changes.

See the [architecture](https://github.com/vizhub-studio/liquid-globe/blob/main/docs/ARCHITECTURE.md)
and [roadmap](https://github.com/vizhub-studio/liquid-globe/blob/main/plans/PROJECT_ROADMAP.md)
for implementation details and planned work.

## Development

```sh
npm ci
npm run check
npm run lint
npm run test:package
```

See the [globe development guide](https://github.com/vizhub-studio/liquid-globe/blob/main/liquid-globe-app/README.md) for browser tests. The modern implementation is MIT-licensed; historical code retains its existing license terms. See [LICENSE](https://github.com/vizhub-studio/liquid-globe/blob/main/LICENSE).

### Cooperative computation

`buildLiquidGlobe` and `buildSphericalLiquidGlobe` return promises, as do dataset and session `query` methods. Pass `signal`, `onProgress`, `onSlice`, and `sliceMs` to cooperative operations as needed. The default build slice target is 4 ms; individual synchronous operations can exceed it. No `Async` suffix is needed. Cancellation rejects with the abort reason. Lightweight accessors, low-level geometry helpers, session construction, and atomic partition ingestion remain synchronous. Synchronous dataset reference methods are internal, not public TypeScript API.
