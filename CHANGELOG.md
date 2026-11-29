# Changelog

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
- Globe: loading progress is a stack in the lower-left corner with one row per
  startup step and per in-flight drill-down layer, including download bytes;
  repaints are throttled so the indicator no longer flickers. See
  `docs/GLOBE-LOADING-PROGRESS.md`.
- Globe: polygons whose subdivisions are loading pulse out of step with each
  other (stable per-polygon period and phase).
- MIT license for modern implementation; legacy license terms preserved.
- ESM package, TypeScript declarations and clean-install tarball validation.

No spherical network streaming, production scalability or physical mobile
parity is claimed. Publication requires separate sign-off.
