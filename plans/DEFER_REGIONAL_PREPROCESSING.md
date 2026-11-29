# Shared regional worker with focus-driven cooperative scheduling

**Status:** implementation in PR #63; final CI and device validation pending. Target main directly, independent of the source cache budget increase.

## Goals

Keep parallel, deduplicated network downloads, but defer expensive geometry preparation until a region is eligible in the current view. Replace per-region Web Workers with one long-lived regional geometry worker, which runs one computational job at a time and can cooperatively interrupt obsolete work.

## Architecture

Three long-lived workers: the existing shared source worker (fetch, parse, source cache), the existing global atlas geometry worker, and a single regional geometry worker (boundary extraction, spherical hierarchy construction and LOD reconstruction for all regions). The main thread retains camera/focus resolution and rendering.

Track download state independently from preparation state: absent/downloading/downloaded, then unprepared/queued/preparing/prepared, then reconstructing/renderable. A downloaded source is not permission to start preprocessing.

- Keep concurrent downloads keyed by canonical URL and existing in-flight deduplication, cache budget and failure semantics. Allow downloads to finish after focus changes. A metadata-only readiness operation must avoid cloning full TopoJSON onto the main thread.
- On each refreshed view, derive eligibility from rendered camera, focus, zoom hysteresis and enabled state. Start or join needed downloads. Completion schedules a fresh eligibility check, never an unconditional preprocessing job.
- Submit only still-eligible work to the shared regional worker, prioritizing the focused region, then existing center-distance ordering for other eligible layers. Preserve parent context, US state/county behavior and non-focused mode. Keep only the newest target LOD per dataset; do not enqueue every camera event.
- Retain direct source-worker-to-regional-worker handoff via MessageChannel. Use a cache-only handoff or equivalent readiness/reservation protocol; if source was evicted between readiness and handoff, return to download-only state. Recheck job eligibility on receipt. Distinguish source URL from preparation identity (including object, mesh options and state ID).
- Keep a bounded, weighted registry of prepared hierarchies inside the shared worker; replace per-region worker/warm-worker counts with explicit hierarchy retention/eviction. Keep reusable prepared frames and last valid visible geometry. Track approximate memory weights and disclose that these are not heap measurements. Set and document the initial registry budget based on measurement; do not silently change the source-cache budget.
- On source change, reset or disposal, invalidate generations, drop obsolete results, and clear or dispose the appropriate worker state. Do not terminate the shared worker just to cancel one region, since that would discard other prepared hierarchies.

## Interruptible cooperative computation (green-thread model)

Implement a resumable job runner inside the regional worker. A single active CPU job runs in bounded work slices; queued jobs are metadata only. Between slices, yield to the worker event loop so incoming focus, cancellation and target updates can be processed. Resume the current job if still relevant, or discard its partial state and select the latest eligible job.

- Use a real task-level yield (e.g. a MessageChannel continuation or timer fallback); a resolved Promise/microtask alone does not allow incoming worker messages to run. Avoid building up queued continuation tasks.
- Give each job a dataset key, generation and job ID, with explicit cancellation and priority changes. Focus updates invalidate obsolete jobs; latest LOD replaces pending LOD and may supersede stale reconstruction without rebuilding a still-needed hierarchy.
- Refactor the actual CPU-heavy loops into resumable phases/iterators, including boundary extraction, topology construction, spherical priorities/BLG building, validation and reconstruction as applicable. Audit third-party or otherwise monolithic synchronous calls and split or replace them where they prevent useful cancellation. Merely wrapping synchronous buildSphericalLiquidGlobe in an async function is insufficient.
- Use a provisional soft 4 ms slice target plus an operation cap/checkpoints; benchmark actual slice and cancellation latency on representative large datasets. Individual operations that overrun the budget must be measured and addressed before claiming a bound. The scheduler should never busy-spin while idle.
- On cancellation, release scratch data; do not commit partially built hierarchies or invalid frames. Keep previously validated prepared hierarchies and frames intact. Check job identity and generation before publishing; transfer packed arrays, and preserve topology/validation guarantees.
- Distinguish source readiness, queued preparation, active preparation, cancellation, prepared-cache hits, and reconstruction in diagnostics. Record slice timing, cancellation latency, job counts, peak registry weight and duplicate fetch counts.

## Implementation sequence within the standalone PR

1. Introduce independent source readiness/prefetch and fresh eligibility admission.
2. Replace per-layer workers with one shared regional worker and keyed engine/frame registry; serialize jobs and coalesce pending targets.
3. Add task-yielding resumable algorithms and cancellation checks, then wire focus invalidation through the scheduler. Migrate the canonical build and query APIs to async; verify output parity against internal synchronous references.
4. Add deterministic scheduler/protocol tests and browser stress tests. Update globe docs and diagnostics.

## Acceptance

- A starts downloading; pan to B before A resolves. A is cached but never starts preparation. Return to cached A and prepare without a new download, assuming no eviction.
- Distinct URLs overlap on the network; shared URLs deduplicate. Cache eviction between readiness and handoff returns to download-only state, never implicit stale preparation.
- Across many regions there is exactly one regional worker and at most one active CPU job; no per-region worker spawning. Global and source workers remain independent.
- While a large A build is executing, switch focus to B. A yields, processes cancellation, releases scratch state, never commits a partial hierarchy, and B begins without waiting for the entire A build. Test actual task delivery and cancellation during expensive stages, not merely stale frame suppression.
- Repeated pan/zoom and focus changes do not create a FIFO backlog; only current eligible jobs and latest LOD targets remain. A prepared parent stays available while the child is prepared. Non-focused mode still completes eligible regions.
- Return to a retained prepared hierarchy without rebuilding it; after eviction rebuild from cached source. Ensure explicit bounded memory retention.
- Out-of-order source/worker messages, errors, reset and disposal cannot resurrect obsolete layers. Preserve packed transfer, last-valid rendering, regional geometry correctness, and synchronous API parity.
- Run unit and browser suites in Chromium and WebKit; measure cancellation and slice latency with realistic data and test on mobile before making performance guarantees.

## Out of scope

No new network concurrency cap, dwell-time debounce, source-cache policy changes, spherical network partitions, or changes to the global atlas worker. No hard real-time cancellation guarantee: cooperative interruption depends on actual checkpoint granularity. A strict once-per-session successful-download guarantee is not implied by bounded caching.

## Maintainer-approved scope expansion

Use generator-based cooperative computation as the primary async public computation API, without a backwards compatibility requirement. Migrate planar and spherical build/query callers, CLI, demos, tests and documentation in this PR before declaring the migration complete. Pure inexpensive accessors need not become asynchronous just for consistency. Add an initial globe loading progress indicator fed by actual stage checkpoints; use stage-local counts where known and indeterminate progress otherwise. Never present a fabricated overall percentage. Keep progress events separate from request completion and ignore obsolete generation messages.

Canonical planar and spherical builds and dataset/session queries now use the cooperative runner. The CLI, worker callers, package consumer and core tests await these APIs. Internal synchronous references remain for parity and CPU-only benchmarks. Both globe runtimes share the regional worker. Remaining atomic stages and actual cancellation latency need device measurement; final CI must pass before merge.
