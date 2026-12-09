# Liquid Globe globe demo

From a checkout with Node 26:

```sh
npm install
npm run build
npm run demo:globe
```

Open http://127.0.0.1:4173/ (redirects to the globe). The existing map demo
remains available with `npm run demo:map`. The shared local server exposes
only allowlisted assets. No VizHub account, external CDN requests, cable data,
city labels, or analytics are needed. Local file inputs stay in the browser.

## Reference and controls

Adapted from the MIT-licensed [Submarine cable globe](https://vizhub.com/viz/rPa9vFJ0kEvpjaJn-280C)
(`index.js`, `map.js`, README, and package.json inspected 2026-11-25).
One finger rotates; two fingers pan and zoom around their midpoint. Wheel zoom
preserves the geographic point under the cursor. The orthographic solver
keeps roll zero and picks the nearest orientation when roots are tied.
For unreachable positions near poles or the limb, a bounded search
minimizes screen-space error. A drag starting outside the globe has no
anchor; zoom without an anchor remains centered. Pointer capture, cancellation,
fresh pinch baselines, third-pointer pause/rebase, and zoom bounds remain.
Plus/minus zoom on the canvas. Resize retains relative zoom and
rotation. Canvas is device-pixel-ratio aware. Idle ocean glow is disabled
while interacting. The renderer intentionally omits the cable overlay.

The local pinned demo dependencies are D3 7.9.2, topojson-client 3.1.0, and
visionscarto-world-atlas 1.0.0 (Natural Earth-derived data) and us-atlas
3.0.1 (US Census cartographic boundaries). These assets are served from the
installed packages; Auto is the default, drawing 110m before preparing 50m in background workers. Either resolution can be selected explicitly. The old
world-atlas 2.0.2 remains a regression fixture. Review dependency and dataset
licenses/provenance before distributing a public standalone bundle. The core
has no new runtime dependencies. The original-geometry mode uses the same
source as the Liquid Globe mode. Local GeoJSON must use D3 spherical winding;
TopoJSON must contain the named countries object.

## Smooth navigation and keyboard flight

Pointer, wheel and pinch input solves a north-up camera goal that preserves
the geographic anchor. The rendered camera follows that goal with an analytical
damped spring (`physics.mjs`, `springStep`), also used for animated reset. Motion
is frame-rate independent; velocity is retained across goal changes and release.
Transient cursor lag is intentional when smoothing is on; the settled view
matches the anchor wherever reachable. With smoothing off, updates snap to the
goal. New grabs use the rendered view; continuing gestures and wheel increments
use the goal so pending motion is not lost. Longitude is unbounded, zoom is springed in log space,
and LOD follows the rendered scale. One rAF scheduler runs only while the camera
is moving. While moving, land is resampled more coarsely without its outline,
and a slow draw is followed by a skipped one; the settled frame is always full
quality. The collapsed
**Navigation** panel has sliders for response time, damping ratio, zoom
sensitivity, and a smooth toggle. All settings start fresh on each page load;
changes apply only to the current page. `?smooth=0|1` overrides smoothing, and
`prefers-reduced-motion` disables it by default.

Keyboard flight uses force-based dynamics, `v' = a - γv`, integrated exactly
by `stepThrust` (drag must be > 0): ←/→/↑/↓ thrust laterally (north-up, diagonals
normalized, speed in screen pixels/s so it feels the same at any zoom), D/C
fly in/out in log-zoom, Space brakes, R resets. Held keys are tracked in a set
and cleared on blur or hidden page; inputs and sliders are ignored. Pointer input reclaims the channels it changes while retaining velocity. Sliders: pan speed, zoom speed
(octaves/s) and drag; acceleration is derived as `γ·v∞`.

## Projections

Settings → Rendering → **Projection** chooses the view projection. The
orthographic globe is the default and keeps its original code paths. The
other options are Equal Earth, Natural Earth, Mercator, Equirectangular
(all north-up "world" maps) and Stereographic (a "globe" projection with
`clipAngle(142)`). They all come from d3-geo core, so there are no new
dependencies. The choice resets to orthographic on each page load unless
`?projection=<id>` explicitly overrides it.

The spherical quadtree, BLG trees and queries are projection-independent,
so switching projection only changes the view. It keeps the centre
longitude, resets to 1x and snaps the camera. `examples/globe/projections.mjs`
holds the registry and a per-projection kit:

- **Camera:** `state.rotation` is always the camera centre. World maps
  rotate by longitude only and translate vertically to centre the
  latitude, so physics, keyboard flight and reset are unchanged. Mercator
  limits the centre latitude to ±80°.
- **Anchoring:** non-orthographic projections invert with a round-trip
  check (off-map points have no anchor). They solve the two centre channels
  by damped Gauss–Newton with a numeric Jacobian (sub-pixel in tests).
- **View cone:** a bounding cap of inverted canvas samples, padded by the
  sample spacing plus 4 px. When any sample is off the map, or the cap
  reaches a hemisphere, the cone is "full". The renderer then skips
  culling, ring clipping and line clipping, and D3 clips everything. This
  is the usual case for world maps near 1x. Diagnostics report the cone
  mode (`analytic | sampled | full`).
- **LOD:** the local pixels-per-radian at the view centre, relative to the
  fitted orthographic globe. It is proportional to scale, so detail never
  drops on zoom-in, and Mercator refines when the poles are centred. A
  maximum over the visible view was rejected because it falls as magnified
  polar regions leave the frame.

Limits: the sampled cone is padded but is not a proof of coverage. World
maps at 1x draw both hemispheres, about twice the vertices of the default
globe. The minimap stays orthographic and draws the main projection's
viewport outline. Regional zoom thresholds remain relative to each
projection's fitted scale.

## Regional boundary layers

Internal US state boundaries activate when a conservative regional cap
intersects the view cone and relative zoom reaches 3x (exit below 2.7x).
County boundaries within each state activate at 6x (exit below 5.4x); use
`?counties=0` to disable them. Configuration in `examples/globe/regional.mjs`
defines the source, object, geographic caps, zoom gates, LOD offset and style.
Caps include Alaska, Hawaii and territories; they can overselect near edges.
Thresholds are provisional, not measured screen-space error bounds.

Each layer lazily loads unprojected 10m TopoJSON and builds a spherical
Liquid Globe hierarchy from its TopoJSON boundary mesh in its own worker.
US state lines include unshared exterior arcs, including Great Lakes shores;
county lines include only shared intrastate arcs. Visionscarto supplies the
base land polygons and international borders. The US state line overlay may
also trace coastlines; it does not change land or water fills. D3 clips line overlays during drawing;
the polygon-only padded clipper is not used for lines. Cross-atlas junctions
may not align exactly. Original mode draws original meshes; source fallback
is reported when regional preprocessing or reconstruction fails. The worker
and last frame stay cached per layer; inactive layers do not start new queries.
Source changes and page teardown terminate workers. Custom files and test
fixtures never activate regional overlays.

## Geometry and limits

Render the original global geometry while preprocessing in a worker. The
spherical engine reuses shared topology and BLG, with D3 geoArea and sampled
geoContains comparisons as an independent reference. Exact consecutive
duplicate coordinates introduced by source quantization or seam aliases are
removed for the engine only. Original source geometry remains untouched.
If a global build fails, the demo attempts exact-coordinate-connected groups;
a rejected group remains entirely original, preserving shared vertices with
neighbors in that group. This is not independent per-country simplification.
Topology-safe preprocessing validates descending removal batches and assigns
corrected shared-vertex activation thresholds before building BLG trees.
Queries do not promote arcs; the demo reports unexpected invalid groups. No arbitrary
feature dropping or ring rewinding. Vertices shared by three or more shapes
remain critical topology junctions at every LOD.
Cross-feature intersection checking and differently digitized boundaries are
still limitations; D3 samples do not prove global spherical validity.

Rotation changes only the D3 projection. Geometry requests depend on zoom
or the manual LOD control, not rotation. LOD follows the rendered camera scale
in quantized 0.1-level increments. The slider sets the base LOD at 1x zoom. For the bundled 50m and 110m
Visionscarto atlases, the globe and minimap share a semantic land/continent/country
tier. Country queries retain their existing 4.2 floor and maximum 19.
Initial and URL-pinned selection uses raw camera LOD: below 2.0 is land,
2.0 to below 4.2 is continent, and 4.2 or above is country. During zoom,
country exits below 4.1 and returns at 4.2; continent exits to land below
1.9 and returns at 2.0. Direct jumps across both thresholds select the final
tier. Land queries are quantized to tenths and clamped to [0, 2.0];
continent queries retain [0, 4.2]. Bundled atlases can zoom out to
0.0625x fitted scale (previously 0.25x). With default base LOD 4, the
globe starts in continent mode and reaches land LOD 0 at the minimum.
Arbitrary local files and the regression fixture retain the existing 4.2
country floor and 0.6x minimum camera scale. These thresholds are provisional, not measured
pixel-error guarantees.

The continent source is dissolved once per atlas load using
`topojson.merge` over groups of source country arcs; it is never unioned
per animation frame. Classification is vendored from Natural Earth 5.1.2
Admin-0 countries and supplementary map units (public domain), joined
primarily through the atlas three-letter code and otherwise numeric IDs
or normalized source names. Country-level classifications take precedence:
Russia is Europe, Turkey and Kazakhstan are Asia, and whole countries
with overseas components are not geographically split. The source
"Seven seas (open ocean)" records are assigned to Antarctica (SGS, ATF,
HMD), Asia (IOT, MDV), or Africa (SHN, SYC, MUS). This is a semantic
country rollup, not a physical-geographic continental boundary dataset.
Unmapped countries or a failed union-area check disable continent mode
without silently dropping land.

Land uses a single MultiPolygon feature with stable ID `land`. The
all-country union already used for continent coverage validation is shared
within the source lifecycle, and is computed directly from original shared
TopoJSON arcs, not by combining reconstructed continent GeoJSON. Internal
country and continent boundaries disappear; disconnected land and valid
holes remain separate. No water gaps are bridged. The land union does not
depend on country classification.

A second bounded worker/scheduler prewarms and reconstructs continent
geometry independently from the country tier. A third is created lazily
near the land transition or at a land pin, with an independent three-level
cache. Inactive tiers do not accept new targets; in-flight work may complete
into their own caches. Only the current tier can supply its frame, with
continent/country fallback while a valid land source is unavailable. The
original dissolved land is available while the worker builds. Invalid land
reconstruction or a land worker failure falls back to the valid land union.
Land validation checks spherical area, ring integrity, and the area and
approximate location of major disconnected components; small islands may
collapse under the existing tree-native policy. These sampled checks are
not a proof of all spherical topology. Classification errors affect only
continents when the all-country union is valid.

Main globe and minimap use the same selected rollup geometry in both
original and progressive modes. Regional borders and country quadtree
overlays are suppressed while a rollup is selected. Diagnostics include
requested/rendered tier, raw/requested/rendered LOD, land and continent
source fallback and errors, vertices and timing. Source changes dispose
all workers and caches. Global reconstruction is completion-throttled: one
active query runs to completion and publishes its frame, while newer targets
overwrite a single pending level. The newest target starts immediately after
completion if it differs from the rendered level. There is no debounce or
fixed delay, and ongoing zoom does not cancel active work. Bounded caches
reuse completed levels, including on direction reversal. The last valid
geometry remains visible during reconstruction. Source changes and page
teardown still dispose the old scheduler and terminate its worker.

Diagnostics distinguish requested/rendered levels, vertex counts, source
fallback, D3-incompatible coarse groups, strict-validator warnings,
build/query latency, atlas payload bytes, and last draw duration. Draw-only FPS
is an estimate, not measured sustained animation FPS. The full atlas is
downloaded up front. No spherical binary artifacts or network partition
streaming are implemented here, and the engine query is never viewport-aware;
there is no claim of bandwidth savings. Render-time culling and clipping are
described below.
High-detail sources may be slow with quadratic reference validation.

## Tests

```sh
npm run check
npx playwright install --with-deps chromium webkit
npm run test:globe:browser
```

The Node suite exercises pointer state, resize, cancellation, timer overlap,
LOD, completion-driven throttling and stale dataset responses; spherical fixtures and a real local 110m atlas
exercise D3 winding, area, containment, projected clipping, shared boundaries,
full reconstruction, and meaningful reduction. Browser scenarios cover mouse,
wheel, keyboard, repeated pinch, drag-to-pinch-to-drag, third pointers,
cancellation, resizing, original-vs-full pixel comparison (fixture and 110m real
atlas at four orientations and two zoom levels), real-atlas loading,
and local-file recovery. Chromium has CDP touch injection in addition to
synthetic PointerEvents; WebKit exercises the pointer events. These are not
physical iOS/Android hardware tests. Globe browser CI uses Node 26. Before declaring
mobile parity, manually verify on iPhone Safari and Android Chrome, including
consecutive pinches, interruptions, orientation changes and rotation at zoom.

## View culling and clipping

The renderer never changes the Liquid Globe query. After a frame is received,
`clip.mjs` trims it to the visible cone per animation frame:

1. Features whose bounding cap misses the view cone are dropped.
2. Rings entirely inside the clip window keep their identity (no copy).
3. A ring crossing the window boundary keeps only its inside vertices plus the
   exact great-circle/boundary crossings. Each outside run collapses to a walk
   along the boundary in the winding direction that preserves the polygon
   interior (clockwise for exterior rings, counter-clockwise for the region a
   hole encloses). Each exit pairs with the first entry met along the
   boundary, so a ring dipping in and out splits into separate rings.
4. A ring with no crossing is classified by azimuth winding around the window
   centre: a covering exterior becomes the window circle, an exterior that does
   not cover the window drops the polygon, and a hole that contains the window
   drops the polygon.

The window is the view cone plus a margin and extra padding, and its result is
reused until the live cone leaves it, so dragging rarely re-clips. Crossings are
computed from a canonical edge orientation so neighbours share bit-identical
points. Views whose cone (plus margin) approaches a hemisphere fall back to
whole-feature culling. The minimap highlights the land geometry submitted to D3, including the padded clip window (not necessarily the exact rectangular viewport). Its dimmed context stays coarse and independent; regional line overlays are not highlighted.

Ring clipping classifies each vertex once with a dot product and retains only visible runs and boundary events, without allocating a visibility bitmap. The diagnostics count classified, inside and outside vertices for scanned rings on the last clip build; cap fast paths and winding fallback work are not included. Global reconstruction still precedes clipping; topology repair is performed during preprocessing.
`?clip=0` restores whole-feature culling for A/B comparison; diagnostics report
vertices and rings drawn, clipped, wrapped and dropped.

Tests compare clipped geometry with the original via `d3.geoContains` on random
views of the 110m and 50m atlases (including poles, the antimeridian and holes)
and compare canvas pixels in Chromium and WebKit. The boundary walk is sampled
every 4 degrees, so shapes right at the window edge are approximate; the margin
keeps that edge outside the viewport.

## Performance notes

Measured on the 50m atlas (`scripts/bench-globe-node.mjs 50m 3`, Node):

| Stage                                               | Worker init | Cold query (median) |
| --------------------------------------------------- | ----------- | ------------------- |
| Original                                            | 26.1 s      | ~1.5-3.9 s          |
| Indexed (sweep-and-prune) planar validation         | 5.4 s       | 0.12-0.25 s         |
| Numeric spherical priority keys                     | 4.2 s       | 0.10-0.23 s         |
| Lazy reconstruction (no eager id lists or key sets) | 4.1 s       | 0.05-0.12 s         |

In a headed Chromium (`scripts/profile-globe-browser.mjs`), the 50m globe is
ready in about 7 s (the original did not finish within 590 s) and ten wheel
zooms plus pans keep a 16.7 ms median frame.

Clipping reuses caps computed once from the full-detail source, builds ring
vectors lazily for visible features only, and pairs exits to entries by sorted
azimuth (`pairPieces`, identical to the O(c^2) reference). Cold clip time at
50m dropped from 46-63 ms to 1-22 ms per view with identical output. Use
`?atlas=auto|110m|50m|fixture` to choose progressive or fixed-resolution startup.

## Fractional LOD and repair

The slider accepts tenth-level values and auto detail derives a continuous
level from projection scale. Level `n.f` keeps every vertex with priority
`<= n` plus the fraction `f` of priority `n + 1` vertices whose stable random
value (a hash of the global vertex ID, never `Math.random()`) is at least
`1 - f`. Selections are nested and deterministic, and shared arcs make
identical choices on both sides of a border. Critical vertices and arc
endpoints are never thinned.

Thinning is only a candidate. `SphericalLiquidGlobeDataset.query` validates each
feature and promotes every arc of an invalid feature to the next integer level
until it is valid. Arcs are shared, so neighbours stay identical.
`promotedArcs` reports how many arcs were promoted. Features that remain
invalid at full detail (malformed source) are isolated by the globe layer.
Small (<30 vertex) dips in vertex count can occur at a fractional level where
repair promotes arcs.

## Tiny polygons and repaired source rings

- **Tree-native islands** (`collapsedRingPolicy: "drop"`): a polygon is shown
  at level L only when its ring has at least 3 distinct vertices activated by
  the sparse quadtree (the third-smallest vertex activation level, cached per
  ring as `ringActivation`). There is no pixel threshold. Visibility is decided
  at the nominal level before validity repair and is frozen: arc promotion
  improves visible polygons but never resurrects hidden ones, and hidden
  polygons are never reconstructed, packed, transferred, clipped or drawn. A
  hole is hidden with its exterior, and a hole and the matching enclave share
  vertex ids, so they appear together. Features without a tree (source
  fallback) are not hidden. Frames report `hiddenPolygons` and `hiddenRings`
  (`data-hidden-polygons`). Original mode is unaffected. This is a
  representability rule, not a size rule: see `plans/TREE_NATIVE_ISLANDS.md`.
- **Self-crossing source rings** (e.g. 110m Sudan) used to force a full-detail
  source fallback. `examples/globe/repair.mjs` now cuts the loops so the feature
  simplifies normally. See `plans/UNSIMPLIFIED_GEOMETRY.md`.

### Quadtree overlay viewport pruning

The shared globe renderer builds an identity-cached sparse cube-face hierarchy
incrementally when the overlay is enabled. Both index construction and
traversal use the existing cooperative frame scheduler (500 items or a soft
4 ms budget per slice). Camera, projection, backing-store and overlay-style
changes cancel stale drawing; a partially built index can resume on the same
immutable cell array. Only occupied cells are drawn; synthetic ancestors are
traversal-only, and duplicate addresses from separate geometry groups are
coalesced.

For a settled view, projected Path2D batches and traversal cursors are retained
by immutable cell-array identity, LOD and color. Base redraws (including
subdivision loading cues) replay published paths in publication order using the
selected canvas blend mode, without restarting traversal. New regional trees
join the work queue; removed or changed trees discard only their own batches.
Retained projected paths are scoped to the active view and released on
interaction, source replacement, overlay disable or disposal. Both globe
runtimes also skip redundant repaints within an unchanged loading-pulse phase.
The retained paths trade view-local memory and replay stroke cost for avoiding
repeated geometry generation and projection; measure actual performance on
dense views and mobile devices.

Conservative spherical caps enclose complete radial cube-face squares, so a
disjoint cap rejects an entire subtree. The overlay uses the same
orthographic viewport cone as the geography renderer, but uses its current
unpadded radius: unlike the geography clipper, the overlay has no padded
geometry-window cache. At low zoom the cone can extend to the full visible
hemisphere. A second great-circle edge test rejects lines that cannot
intersect the cone before allocating longitude/latitude geometry. D3 and
the canvas still perform final clipping of surviving lines.

Diagnostics report input and indexed counts, unique occupied cells, visited
nodes, pruned subtrees, rendered cells, cells with no intersecting edges,
geometry-generation time, and elapsed completion time. Index construction
is a one-time cost per cell-array identity; subsequent draws reuse the index
and cached caps. The viewport cone bounds the rectangular canvas and can
therefore conservatively retain geometry outside the actual canvas edges.
