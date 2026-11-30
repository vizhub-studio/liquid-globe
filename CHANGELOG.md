# Changelog

## 0.1.1

- Add UMD browser bundles, `dist/liquid-globe.umd.js` and
  `dist/liquid-globe.umd.min.js` (with source maps), exposing a `LiquidGlobe`
  global for `<script>` tags, CDNs and VizHub. The ESM entry is unchanged.
- `unpkg` / `jsdelivr` fields and a `liquid-globe/umd` export point at the
  minified bundle.

## Unreleased — Liquid Globe

- Rename the npm package to `liquid-globe`, the CLI to `liquid-globe`, and public APIs to Liquid Globe names.
- Breaking format identity: manifests use `liquid-globe`, and partition magic is `LGLB`; old bundles must be rebuilt.
- Rename the React application directory and deployment identity. No compatibility aliases.

## 1.1.0 — final `@vizhub/quadstream` release

- Published the rename notice for the retired scoped package, pointing to
  [Liquid Globe](https://www.npmjs.com/package/liquid-globe).
- No runtime or CLI functionality changed in that release. The new unscoped
  package starts at its own version 1.0.0.

## 0.1.0 (unreleased)

First planned experimental npm release of the modern library, then named Quadstream.

- Deterministic shared topology, sparse quadtree and BLG reconstruction.
- Planar GeoJSON/TopoJSON interchange, viewport selection, v1 binary partitions,
  partial sessions and transport-independent loading.
- CLI for build, inspect, validate, query and benchmark.
- MapLibre integration and experimental in-memory spherical reconstruction.
- Standalone map and globe demos with regression tests.
- Globe: spring-smoothed pointer navigation and continuous keyboard
  "spaceship" flight (thrust + viscous drag) with tuning sliders.
- Globe: international ADM1 layers that exceed the source cache budget hand off
  through a transient reservation, and dense datasets escalate spherical
  quadtree resolution instead of failing to load.
- Globe: Settings → Rendering → Projection selects Equal Earth, Natural
  Earth, Mercator, Equirectangular or Stereographic as well as the default
  orthographic globe. View-layer only: no worker rebuild or refetch.
- MIT license for modern implementation; legacy license terms preserved.
- ESM package, TypeScript declarations and clean-install tarball validation.

No spherical network streaming, production scalability or physical mobile
parity is claimed. Publication requires separate sign-off.
