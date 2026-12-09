# Progressive atlas initialization

Implemented on top of the three-tier landmass rollup (#78). Auto mode
stages 110m then 50m; explicit atlas pins and custom geometry bypass the
upgrade. The shared atlas-session module owns workers, schedulers, decoded
geometry, rollups, adjacency and initial frame. The shared coordinator
starts only after the first drawable frame and promotes only the current
generation's candidate. Promotion is tied to the live camera's semantic
tier, not a captured startup camera or exact target convergence during motion.

Both demos use the same coordinator, source-worker handoff, and tier
controller. The high-resolution worker prepares topology-derived metadata
and country reconstruction independently. Candidate rollup workers are
lazy; after promotion the normal prewarm policy resumes. Source worker cache
requests may finish after cancellation without publishing obsolete geometry.
Regional caches are not reset on automatic promotion.

Tests cover controlled session lifecycle, stale replies, worker handoff,
real atlas metadata, navigation at all three tiers, failure, fixed selection
and supersession. The browser suite also retains direct 50m comparison.
Remaining validation: run root checks and both Chromium/WebKit suites;
measure first interactive vs direct 50m, full resolution time, frame latency,
long tasks, and peak memory on cold/warm desktop and physical mobile.
Do not assert a speedup until the measurements are collected.
