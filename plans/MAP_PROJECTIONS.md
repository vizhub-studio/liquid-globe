# Selectable map projections (PR scope)

> **Status: implemented.** `docs/GLOBE.md` ("Projections") describes the shipped
> behaviour. Where the implementation differs from this scope:
>
> - All projection logic (cone, anchor solver, LOD ratio, viewport outline)
>   lives in `examples/globe/projections.mjs`; `cull.mjs` and `lod.mjs` are
>   unchanged apart from a full-cone passthrough.
> - World maps keep the camera's latitude channel as the view-centre
>   latitude (no `panY`). Vertical translation is derived from it, so
>   physics and keyboard flight are untouched. Mercator clamps the centre
>   to ±80°.
> - LOD uses the local scale at the view centre only (see §4).
> - Node tests are in `test/globe-projections.test.mjs`; the browser test is
>   in `quadstream-globe/test/browser/scaffold.spec.mjs`. Per-projection
>   pixel comparisons and the Equal Earth bench are still to do.

## Goal

Add a **Projection** drop-down to the globe's Settings → Rendering panel with
the current orthographic globe (default, unchanged) plus five popular D3
projections. Everything else in the demo (Quadstream vs Original mode, LOD
slider, quadtree overlay, regional ADM1/ADM2 layers, minimap, smooth
navigation, keyboard flight) keeps working in every projection.

| id                  | Label            | D3 factory              | Family | Notes                                     |
| ------------------- | ---------------- | ----------------------- | ------ | ----------------------------------------- |
| `orthographic`      | Globe (default)  | `geoOrthographic`       | globe  | Existing code path, untouched             |
| `equal-earth`       | Equal Earth      | `geoEqualEarth`         | world  | Equal-area pseudocylindrical              |
| `natural-earth`     | Natural Earth    | `geoNaturalEarth1`      | world  | Compromise pseudocylindrical              |
| `mercator`          | Mercator         | `geoMercator`           | world  | Conformal; clamp latitude pan to ±85°     |
| `equirectangular`   | Equirectangular  | `geoEquirectangular`    | world  | Plate carrée                              |
| `stereographic`     | Stereographic    | `geoStereographic`      | globe  | Conformal azimuthal; `clipAngle(142)`     |

All six are in d3-geo core, already pinned at D3 7.9.2, so **no new
dependencies** (Robinson/Winkel tripel would need `d3-geo-projection`).

## Key finding: the quadtree does not need to change

The spherical engine is already projection-independent:

- The hierarchy lives on six cube faces of the unit sphere
  (`buildSphericalQuadstream`); vertex priorities, BLG trees, the
  topology-safe activation thresholds and tree-native island visibility are
  all computed in 3D, with no screen or projection input.
- Queries take only a level (`query({ level })`); they are never
  viewport-aware. Rotation already "changes only the D3 projection".
- Output is lon/lat GeoJSON in D3 spherical winding, which every D3
  projection renders correctly, including antimeridian cutting and polar
  caps.

So the worker, geometry caches, completion-throttled scheduler, regional
workers and the library under `src/` are **out of scope**. The work is
entirely in the demo's *view layer*, where orthographic is assumed in four
places:

1. **Renderer** – `map.mjs` and `minimap.mjs` hard-code `d3.geoOrthographic()`.
2. **View cone** – `cull.mjs#orthographicViewCone` derives the visible
   spherical cap analytically (`asin(cornerDist / scale)`), and that cone
   drives feature culling, ring clipping (`clip.mjs`), line clipping,
   quadtree-overlay pruning and regional-layer activation
   (`runtime.mjs:528` injects it as `viewCone`).
3. **Camera and anchoring** – `north-up.mjs` (`globeAnchor`,
   `anchorRotation`) analytically inverts the orthographic equations; the
   physics camera's channels are `[yaw, pitch, logZoom]`.
4. **LOD** – `lod.mjs` maps `scale` (globe radius in px) to a level, which
   only means "pixels per radian" for azimuthal projections at the centre.

## Design

### 1. Projection registry – `examples/globe/projections.mjs` (new)

```js
export const PROJECTIONS = {
  orthographic: { label: "Globe", family: "globe", create: (d3) => d3.geoOrthographic() },
  "equal-earth": { label: "Equal Earth", family: "world", create: (d3) => d3.geoEqualEarth() },
  // …
  stereographic: { label: "Stereographic", family: "globe",
                   create: (d3) => d3.geoStereographic().clipAngle(142) },
};
export const DEFAULT_PROJECTION = "orthographic";
export function createProjection(d3, id, state) { /* rotate/scale/translate */ }
export function fitScale(d3, id, width, height, margin) { /* fitExtent on Sphere */ }
```

Each entry also carries `maxLat` (Mercator 85°) and `navigation`
(`"globe"` or `"world"`). `createGlobeRenderer` and the minimap receive the
projection id instead of constructing `geoOrthographic` themselves.

### 2. Generalised view cone – `viewCone(projection, state)` in `cull.mjs`

- **Orthographic:** call the existing `orthographicViewCone` (bit-identical
  default).
- **Other projections:** sample the canvas border and a coarse interior grid
  (about 8×8), `projection.invert` each sample, and compute a bounding cap
  (centre = normalised mean vector, radius = max angular distance, times
  the existing `CLIP_RADIUS_SCALE` plus a pixel-derived margin).
- **Full-world fallback:** if any sample is off the map (invert returns
  null or the point fails a round-trip check), or the radius exceeds
  `CLIP_MAX_RADIUS_RAD`, return a full-sphere cone (`viewRadius = π`). The
  clipper already degrades to whole-feature culling near a hemisphere; at π
  nothing is culled. This is the common case for world projections at low
  zoom, where the whole map is visible anyway.

Every consumer (clip, cull, line clipper, quadtree overlay, regional caps,
minimap highlight) already takes a cone object, so swapping the source at
`runtime.mjs:528` and in `map.mjs` covers them all.

### 3. Navigation

**Globe family** (orthographic, stereographic): keep the current
`[yaw, pitch, logZoom]` camera.
- Orthographic keeps the analytic `north-up.mjs` solver.
- Stereographic uses a new generic solver (below), because its visible
  region exceeds a hemisphere and the analytic solver rejects back faces.

**World family** (equal-earth, natural-earth, mercator, equirectangular):
rotation is `[λ, 0, 0]`, so north stays up and the map stays flat.
- Horizontal drag rotates λ (seamless infinite wrap via D3 antimeridian
  clipping).
- Vertical drag pans the translation. The physics camera's second channel
  is reinterpreted as `panY` in scale-normalised units (`ty / scale`), so
  springs, damping and keyboard thrust work unchanged. Clamp so the map
  edge (or `maxLat` for Mercator) can't leave the viewport.

**Generic anchor solver (in `projections.mjs`):**
- Anchor: `projection.invert(pointer)`.
- After a zoom or drag, solve the two free parameters (`λ, φ` for globe;
  `λ, panY` for world) so that `projection(anchor)` lands on the pointer.
  Use up to 12 damped Gauss–Newton steps with a numeric Jacobian, starting from the
  current view, then clamp.
- Only `orthographic` dispatches to the analytic solver, so the default
  gesture behaviour and its tests are untouched.

### 4. LOD calibration – `pixelsPerRadian(projection, view)` in `lod.mjs`

Replace "scale" as the LOD input with the measured local scale factor at
the **view centre** (max of the meridian and parallel pixel derivatives,
relative to the fitted orthographic globe).
- Orthographic keeps `scale / initialScale` exactly.
- For Mercator, the poles refine when they are centred.
- *Implementation note:* taking the maximum over the whole visible view was
  tried and rejected. At low zoom the magnified poles dominate, and as they
  leave the frame the level *drops* while zooming in.
- `MIN_AUTO_LEVEL`, hysteresis and quantisation are unchanged.
- The zoom ratio (regional ADM1/ADM2 thresholds, `levelForZoom`) is
  `scale / fittedScale(projection)`. Each projection gets its own fitted
  initial scale from `fitExtent` on `{type: "Sphere"}`.

### 5. Settings and state

- `App.tsx`: add `<select id="projection">` as the first control in
  Rendering.
- Persist to localStorage `quadstream-globe-projection`. Add a
  `?projection=<id>` override, matching the `?smooth=` / `?atlas=`
  conventions. Default is `orthographic`.
- On change: keep the centre longitude (and latitude for globe → globe),
  reset zoom to 1× of the new fitted scale, **snap** the camera (don't
  spring across projections), invalidate the clipper window and overlay
  traversal, and call `requestLevel()`. No worker rebuild and no geometry
  refetch.
- Reset view (`R` / button) resets to the active projection's default.
- Diagnostics: add `projection`, cone mode (`analytic | sampled | full`)
  and px/rad to the panel and `data-*` attributes for the tests.

### 6. Minimap

Keep it orthographic, rotated to the view centre: it's a locator, so a
globe stays the most legible. Draw the viewport outline from the main
projection's inverted border samples (§2) instead of the orthographic
inverse at `minimap.mjs:14-26`.

## Files touched

| File                                   | Change                                                             |
| -------------------------------------- | ------------------------------------------------------------------ |
| `examples/globe/projections.mjs`       | **new** registry, fit, cone, anchor solver, LOD ratio              |
| `examples/globe/cull.mjs`              | `viewCone(projection, state)`, sampled cap, full-world fallback    |
| `examples/globe/map.mjs`               | accept a projection id; use `viewCone`                             |
| `examples/globe/minimap.mjs`           | outline from inverted samples                                      |
| `examples/globe/lod.mjs`               | `pixelsPerRadian`                                                  |
| `examples/globe/interaction.mjs`       | dispatch anchor solver by family; world-family pan                 |
| `examples/globe/physics.mjs`           | `panY` channel semantics and clamps for the world family           |
| `quadstream-globe/src/globe/runtime.mjs` | projection state, persistence, URL param, switch handler         |
| `quadstream-globe/src/App.tsx`         | drop-down                                                          |
| `docs/GLOBE.md`, `CHANGELOG.md`        | new "Projections" section, limits                                  |

The legacy `examples/globe/index.html` demo gets the shared-module changes
but no UI; it stays orthographic.

## Tests

**Node (`test/`):**
- `globe-projections.test.mjs`: registry and fit, with every projection
  rendering the 110m atlas without NaN path output.
- `globe-cull.test.mjs`: for each projection and random views (poles,
  antimeridian, high zoom), every inverted canvas pixel on a dense grid
  lies inside the sampled cone (conservativeness). Full-world fallback
  triggers at 1×. Orthographic output is identical to today.
- `globe-anchor.test.mjs`: after wheel zoom and drag, the anchor reprojects
  within 0.5 px wherever it's reachable, for all projections. World
  clamps hold.
- `globe-lod-step.test.mjs`: orthographic `pixelsPerRadian === scale`.
  Mercator at a high-latitude view gets a higher level than at the
  equator, capped at +2.

**Browser (Playwright, Chromium + WebKit):**
- Select each projection and reach ready with no console errors.
- Original vs full-detail pixel comparison per projection (reuse the
  existing harness).
- Wheel zoom keeps the anchor fixed.
- Selection persists across reload, and `?projection=` overrides it.
- Existing orthographic snapshots pass **unmodified**; this is the
  acceptance check for "default behaviour stays the same".

**Bench:** run `scripts/profile-globe-browser.mjs` on 50m for Equal Earth
at 1× (whole world drawn, no culling). Record the median frame time in
GLOBE.md.

## Acceptance criteria

1. With no stored preference and no URL parameter, the demo is
   pixel-identical and behaviour-identical to `main`.
2. Every projection supports:
   - Quadstream and Original modes
   - auto and manual LOD
   - the quadtree overlay
   - regional layers
   - minimap, reset, smooth navigation and keyboard flight
3. Switching projection triggers no worker rebuild or network fetch.
4. `npm run check`, `npm run lint` and the globe browser suite all pass.

## Risks and open questions

- **Sampled cone isn't provably conservative.** It uses a margin and a
  dense test. A shape at the window edge could show the synthesized
  boundary walk (4° sampling). The fallback is to raise the margin or use
  the full-world cone.
- **World maps at 1× draw both hemispheres.** That's roughly twice the
  vertices of the orthographic default, so check the 16.7 ms frame budget
  on 50m. The coarse-while-moving path still applies.
- **The LOD rule is still provisional.** It isn't a measured screen-space
  error bound, same as today. The local-scale rule is a better proxy, not
  a guarantee.
- **Stereographic is the only new globe-family projection.** If the
  generic solver proves fiddly near the clip angle, swap it for Azimuthal
  Equal Area or drop it to a follow-up and ship four.
- **Open:** should the dropdown hold five options *including* orthographic,
  or orthographic plus five? This scope assumes plus five.

## Suggested commit sequence

1. Projection registry and renderer/minimap parameterisation. Orthographic
   only, no behaviour change.
2. `viewCone` generalisation with conservativeness tests.
3. `pixelsPerRadian` LOD.
4. Generic anchor solver and world-family navigation.
5. Settings UI, persistence, URL param, diagnostics.
6. Browser tests, bench numbers, docs and changelog.

Commits 1–3 are safe to land on their own if the PR needs splitting.
