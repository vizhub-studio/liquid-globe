# Continent rollup below country LOD

## Goal

Implement this in one independent PR against main. Extend the globe's semantic
hierarchy above countries: continents → countries → existing regional
administrative subdivisions. At zoom levels below the current country
rendering floor of 4.2, draw dissolved continent polygons, not individual
countries. Preserve the existing scale-to-LOD curve and country rendering at
and above 4.2. This is a demo integration first, not a change to the core BLG
simplification contract.

## Implementation

- Separate the continuous requested LOD, semantic geography tier and geometry
  reconstruction LOD in `examples/globe/lod.mjs` and the globe runtime.
  Rename/document the existing 4.2 floor as the country threshold; choose a
  lower continent reconstruction floor based on spherical validity and visual
  regression checks. Do not extrapolate unsupported BLG levels. Preserve
  tenth-level quantization and the existing maximum of 19.
- Derive the requested LOD from the actual rendered camera scale (including
  the manual base-LOD slider and projection calibration). Allow zooming out
  below 4.2, including via wheel, pinch, keyboard C, and controls. Inspect the
  camera's separate zoom bounds and lower the minimum if necessary to make
  the continent tier reachable at default settings. Keep a finite sensible
  minimum scale and leave the zoom-in curve unchanged.
- For the bundled 50m and 110m country TopoJSON sources, add a deterministic
  mapping from stable source country IDs to continent IDs and names. Audit
  completeness and provenance for both resolutions. Use an explicit
  conventional seven-continent classification, with documented policies for
  transcontinental countries, dependencies, overseas territories, and
  Antarctica. Prefer geographic component assignments when source metadata
  reliably supports them; otherwise document country-level assignment and
  its limitations. Never silently discard unmapped source geometry.
- Construct continent MultiPolygons by dissolving shared TopoJSON arcs using
  the existing topojson-client merge functionality (or equivalent shared-arc
  union). Preserve exterior coastline, islands, holes, winding, and shared
  boundaries between different continent groups. Do not concatenate country
  polygons or introduce artificial internal borders. Derive from the same
  atlas resolution as the country layer. Compute once per source, cache the
  result, and feed it through the existing spherical preprocessing pipeline.
  Validate any source topology limitations; fail safely to the last valid
  frame or a valid source representation rather than displaying partial land.
- Prewarm the coarse continent geometry asynchronously; retain a last-valid
  frame until the desired tier is ready. Use tier/source identity as well as
  numeric LOD in scheduler/cache keys and stale-response checks. Keep worker
  lifecycle and cache memory bounded; never allow an obsolete country or
  continent response to overwrite the newly selected tier. Avoid work on
  rotation alone.
- Render continent fills and only dissolved continent boundaries (where
  adjacent continents share a border) at low LOD. Hide internal country and
  administrative boundaries in continent mode. Globe and minimap must agree
  on tier, including original/source comparison mode for supported atlases.
  Preserve existing higher-LOD ADM activation and behavior.
- Add a small explicit hysteresis band around 4.2 to avoid tier thrashing
  during inertial zoom; preserve 4.2 as the nominal threshold and document
  exact entry/exit behavior. Switch complete, valid frames atomically with
  continuous camera motion; avoid blank frames, duplicate outlines, flashing,
  or compulsory crossfades. Keep cursor/pinch anchors, reset, reduced-motion
  behavior, alternate projections, and keyboard velocity intact.
- Audit manual LOD controls, URL pins and diagnostics. Permit low-LOD pins
  for supported atlases; display requested/rendered LOD and requested/rendered
  tier independently, including pending/fallback states. Keep arbitrary user
  GeoJSON/TopoJSON and custom fixtures on the existing country/source path
  unless they explicitly provide compatible continent grouping metadata.
- Update `docs/GLOBE.md` and relevant diagnostics/runbook documentation to
  describe the new hierarchy, calibration, classification limitations, and
  low-LOD validation procedure.

## Tests and acceptance criteria

- Unit tests: continuous/quantized LOD below 4.2; unchanged calibration above
  the transition; hysteresis in both directions and exact boundaries; finite
  scale limits; manual and URL overrides; custom-source fallback.
- Topology fixtures: adjacent countries assigned to the same continent lose
  their internal shared arc; adjacent different continents retain their
  boundary; disconnected islands and holes remain; unmapped IDs are detected;
  source geometry is not mutated; spherical winding/complement remains valid.
- Real 50m/110m atlas regression: all source countries accounted for; no
  unintended land loss; expected continent groups including Antarctica;
  dissolved area and sampled D3 containment agree with the original land
  within justified tolerances; compare geometry at low LOD, near 4.2, and at
  full reconstruction; verify no invalid rings or full-sphere complements.
- Scheduler tests: rapid bidirectional transitions, stale completion order,
  failed builds, cache hits, source changes, worker disposal, and minimap
  synchronization. Preserve existing last-valid-frame behavior.
- Browser tests: zoom out through 4.2 with wheel, pinch and keyboard, zoom
  back in, rapidly reverse during inertia, rotate while below threshold,
  resize/reset and switch projection/atlas. Confirm camera continuity,
  country boundaries absent only at the continent tier, no blank or flickering
  frames, and restored country/ADM boundaries at higher detail. Capture
  representative screenshots at both sides of the threshold.
- Run existing `npm run check` and `npm run test:globe:browser` during
  implementation validation. Report coarse vertex counts, build latency and
  query/cache behavior versus the current 4.2 country floor. No claim of
  bandwidth savings from this change.

## Out of scope

New political geography data providers, global custom-data classification,
changes to public core API unless essential, runtime geographic union per
animation frame, network partition streaming, or unrelated navigation and
administrative-layer refactors.

This is a scoped implementation plan, not implemented functionality. Exact
lower LOD/zoom floor and hysteresis width remain to be calibrated and recorded
against the bundled atlases.
