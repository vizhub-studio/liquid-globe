# Regional subdivision loading: Canada and the capacity cliff

This document records a correctness bug in the globe's international ADM1
loading path and the fixes that make every generated layer usable. It is a
companion to [INTERNATIONAL-BOUNDARIES.md](./INTERNATIONAL-BOUNDARIES.md) and
[globe-geometry-cache.md](./globe-geometry-cache.md).

## Symptom

Zooming into Canada (above the ADM1 activation threshold) never drew
provincial boundaries. The country geometry appeared to download and then the
pipeline stalled: the layer stayed unusable and diagnostics eventually reported
a failure. The same happened for a subset of other countries, not always the
largest ones.

## Reproduction

A Playwright probe against the React globe dev server centered the camera on
Canada (`globeDebug.setView({ rotation: [100, -60, 0], scale: initial * 6 })`)
and polled `#globe[data-regional-layers]`. The failing layer reported:

```
can-adm1: error (Regional source exceeds the source cache budget)
```

Running the same pipeline in Node localized a second, independent failure that
only appeared after the first was removed:

```
Error: Spherical quadtree capacity exceeded at vertex 29153
```

## Root cause 1: oversized source rejected by the source cache

The shared source worker parses regional TopoJSON and retains it in an LRU
cache. Retention is decided by `createGeometryCache().canRetain(bytes)`, which
uses a `bytes * 4 + 128 <= 256 MiB` estimate for the parsed representation.
`can-adm1` is 139.5 MiB on disk (≈558 MiB estimated), which cannot fit.
The scheduler treated `cacheable === false` as a permanent failure:

```js
if (result.cacheable === false)
  fail(layer, "Regional source exceeds the source cache budget");
```

The source worker had already downloaded and parsed the topology, but it was
not stored anywhere, so the subsequent cache-only worker handoff could never
succeed. Only two catalog entries exceed the budget: Canada (139.5 MiB) and the
Philippines (94.9 MiB).

### Fix: bounded transient reservation

Oversized topologies are parked in a bounded reservation instead of the
long-lived LRU. The `prefetch` result advertises `reserved: true`, and the
immediate cache-only `connect` consumes that same parsed object, so the source
is downloaded and parsed exactly once. Reservations are released on handoff or
evicted oldest-first when the reservation budget is exceeded. The long-lived
source-cache budget is deliberately unchanged.

- `examples/globe/source-reservations.mjs` — new bounded store with
  `reserve`/`take`/`has` and byte accounting.
- `examples/globe/source-worker.mjs` — reserves sources that cannot be
  LRU-retained and serves them from the reservation on a cache-only handoff.
- `examples/globe/shared-regional.mjs` — treats `reserved` as source-ready
  instead of failing.

## Root cause 2: spherical quadtree capacity cliff

The spherical priority builder assigns each vertex the shallowest free cube
cell. When vertices are clustered more tightly than the finest requested cell,
shallower cells are consumed and a vertex can run out of levels, at which point
the builder throws `Spherical quadtree capacity exceeded`. Real
geoBoundaries gbOpen data mixes duplicated survey points with dense coastlines,
so this is common, not exotic.

A scan of all 186 generated ADM1 layers (built with the worker's
`includeExternal: false` policy) found **76 layers** that fail at the default
`maxLevel: 20`. The required resolution was:

| maxLevel needed | layers |
| --------------- | ------ |
| 20 (default)    | 110    |
| 21              | 14     |
| 22              | 21     |
| 23              | 16     |
| 24              | 20     |
| 25              | 5      |

All 186 build and return valid geometry once the resolution is grown. None
require more than level 25, within the supported maximum of 26.

### Fix: opt-in `escalateCapacity`

`buildSphericalLiquidGlobe` now accepts `escalateCapacity`. When enabled, an
explicit capacity failure grows `maxLevel` and retries **reusing the already
built topology** instead of rebuilding it:

```ts
export interface SphericalBuildOptions {
  maxLevel?: number;
  /**
   * Reuse the built topology and grow maxLevel on an explicit quadtree capacity
   * failure, up to the supported maximum. Defaults to false so callers still
   * observe the explicit failure.
   */
  escalateCapacity?: boolean;
  alwaysVisiblePolygons?: ReadonlyMap<string, number>;
}
```

The behavior stays opt-in so library callers and the existing
`buildSphericalPriorities` contract still surface the explicit failure. The
shared regional worker enables it through `buildRegionalLiquidGlobe`.

### Performance note

The first implementation retried the whole `buildSphericalLiquidGlobe`, which
rebuilt the topology on every attempt. That added 12–23 seconds on large
datasets. Moving the loop below topology construction reduced the overhead to
2–4 seconds, and to ~0.1 seconds for Canada:

| dataset  | one build at final level | with escalation (before) | with topology reuse (after) |
| -------- | ------------------------ | ------------------------ | --------------------------- |
| rus-adm1 | 13.6 s                   | 32.2 s                   | 16.1 s                      |
| ind-adm1 | 12.4 s                   | 35.6 s                   | 16.7 s                      |
| fra-adm1 | 8.4 s                    | 20.6 s                   | 10.5 s                      |
| can-adm1 | 1.0 s                    | 1.8 s                    | 1.1 s                       |

Vertices assigned levels deeper than the requested query level are near
duplicates within metres of each other; hiding them at level 19 keeps the
validated frame correct while removing the capacity failure.

## Tests

- `test/globe-regional-capacity.test.mjs`
  - a clustered input fails at level 20 and succeeds through the worker,
  - a non-colliding input stays at level 20,
  - escalation emits exactly one `Construct topology` stage (topology reuse),
  - the library option is opt-in and returns a valid dataset.
- `test/globe-geometry-cache.test.mjs`
  - reservations are taken exactly once, reject entries over budget, and evict
    oldest-first; `canRetain` boundary behavior.
- `liquid-globe-app/test/browser/globe.spec.mjs`
  - Swiss ADM1 (small source that needs escalation) renders with
    `failedLayers === 0`,
  - oversized Canada downloads exactly once through the reservation and then
    renders; both tests skip when the gitignored local data is absent.

## Verification

- `prettier`, `lint`, `typecheck` clean.
- `npm test`: 358 passing node tests.
- `liquid-globe-app` `npm run check` clean (typecheck, lint, unit coverage).
- Root browser suite: 49 passed, 1 skipped.
- React globe browser suite: 63 passed, 1 skipped (Chromium + WebKit, run in
  the `mcr.microsoft.com/playwright:v1.65.1-noble` container).
- CI steps re-checked: `examples/hello.mjs`, the CLI, and
  `npm run test:package`.

## Follow-ups

- `maxSliceMs` on large cooperative builds still overruns the 4 ms target
  (observed ~190 ms for Canada); slice granularity needs measurement.
- Source reservation and source-cache budgets are estimates, not measured heap
  limits; mobile memory still needs device validation.
- ADM2 without a reliable ADM1 parent mapping remains suppressed in focused
  mode, as documented in [INTERNATIONAL-BOUNDARIES.md](./INTERNATIONAL-BOUNDARIES.md).
