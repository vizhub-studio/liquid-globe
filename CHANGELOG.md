# Changelog

## 1.1.0

- Final notice release of `@vizhub/quadstream`: the project has been renamed to
  [Liquid Globe](https://www.npmjs.com/package/liquid-globe).
- Future development and releases will use the unscoped `liquid-globe` package.
- Existing library and CLI functionality are unchanged. The old package will be
  deprecated, not unpublished.

## 0.1.0 (unreleased)

First planned experimental npm release of the modern Quadstream library.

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
