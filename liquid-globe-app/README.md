# Liquid Globe

The React/Vite globe is the published demo. The root library is renderer-independent; the legacy globe remains available for parity tests.
See the [migration plan](../plans/REACT_VITE_DEMO.md) for historical context.

Use Node 26 for the app (the library retains its own Node support).
Install and build the root package first (`npm --prefix .. ci` and `npm --prefix .. run build` from this directory), then run `npm ci` in this directory. The app uses the root-pinned D3, TopoJSON and compiled geometry library. Geometry is loaded from version-pinned CDN sources and cached.

- `npm run dev` — isolated Vite development server.
- `npm run check` — typecheck, lint, and unit tests with Node coverage.
- `npm run test:browser` — build and test the production app under /migration/.
- `npm run test:baseline` — legacy fixture capture with screenshots and JSON.
  Requires root dependencies installed and `npm --prefix .. run build` first.
  Install Chromium and WebKit via `npx playwright install` if not already available.

The dedicated workflow uses Node 26 and the matching Playwright browser image.
Install dependencies from the committed lockfiles using `npm ci`.

## Baseline methodology

The baseline uses a fixed 1100 × 850 viewport, DPR 1, local fixture, disabled
navigation smoothing, and a shared deterministic camera trace. It records the
settled camera and geometry diagnostics and canvas images for four views.
Results are per-run artifacts, not yet accepted golden snapshots. The startup
and observed convergence values include browser automation overhead and are
diagnostic, not frame-time or promotion gates.

For parity and performance in later phases, run legacy and React with the same
browser build, hardware, fixtures, camera trace, viewport and fonts; retain
raw timings and repeat runs to measure noise. Add instrumentation for actual
frame time, input-to-frame latency, idle draws, worker and memory metrics, and
label-off/on comparisons before asserting the plan's proposed thresholds.
The React app now mounts the legacy globe algorithms through a lifecycle adapter and uses ESM imports and Vite module workers. Both apps register the same 25 browser scenarios from `test/browser/globe-suite.mjs`; the Vite suite tests the production build under `/migration/` in Chromium and WebKit. The legacy entry point and core runtime are unchanged. The published globe includes international ADM1 and US state/county layers. Eligible boundaries use Liquid Globe reconstruction; the legacy comparison and browser parity suite remain available. City labels and full comparative benchmarks are separate work.

## GitHub Pages deployment

The public React globe is hosted at
<https://vizhub-studio.github.io/liquid-globe/>. In the repository's Settings →
Pages, select GitHub Actions as the publishing source (one-time setup).
The `globe-pages.yml` workflow builds the root library and this app using the
committed lockfiles, with Vite base `/liquid-globe/`. It smoke-tests the actual
production output under that path in Chromium and WebKit before uploading only
`liquid-globe-app/dist` to Pages. Pull requests build and test without publishing;
updates to `main` publish automatically, and the workflow can also be dispatched
manually from `main`. The legacy globe remains available locally and unchanged.

To reproduce the Pages build from this directory after installing dependencies:

```sh
npm run build -- --base=/liquid-globe/
GLOBE_BASE_PATH=/liquid-globe/ npx playwright test --config playwright.config.mjs scaffold.spec.mjs
```

The default browser parity suite continues to use `/migration/`.

## Regional scheduling and startup progress (implementation preview)

The React globe uses a single shared regional geometry worker in addition to the source and global workers. Source downloads finish into the cache independently of geographic focus; a fresh camera update admits only eligible regional jobs. The worker serializes expensive jobs, retains a bounded approximate-weight hierarchy cache, and cooperatively cancels obsolete preparation at generator checkpoints. The startup progress bar reports actual stage-local work counts where known and indeterminate progress otherwise. The 4 ms computation slice is a soft target, not a measured cancellation bound; synchronous TopoJSON mesh extraction, sorting, and individual validation operations can overrun it. Both globe runtimes now share the regional worker. The canonical library build and query methods are asynchronous; internal synchronous references support parity tests and CPU-only benchmarks. Final browser and mobile-device validation remains necessary.

## Progressive atlas startup

Auto (the default) first prepares and draws the 110m atlas. Only after that
draw does it queue the 50m source on the next animation frame. The source
worker transfers cached, parsed topology directly to a separate geometry
worker. Country decoding, topology dissolution, adjacency, spherical builds
and rollup frame validation occur in workers. The active 110m workers continue
servicing navigation. The candidate lazily prepares the requested country,
continent or land tier and is promoted immediately before a draw when it can
supply valid geometry for that tier; continuous navigation need not settle.
The old session is disposed after the renderer switches references.

The camera and compatible regional caches are retained; focus is recalculated
against the new atlas. A failed background upgrade leaves the coarse globe
usable; the existing diagnostics report the error. Explicit atlas selections,
custom files, retry and unmount invalidate pending candidates. A source cache
request already underway may finish into the shared bounded cache; it cannot
publish a stale frame. Fixed-resolution URLs remain supported.

Diagnostics include the active atlas, upgrade phase/error, first interactive
and full-resolution draw time, and current/peak atlas geometry worker counts
(excluding source and regional workers). Compare Auto with `?atlas=50m` in
cold/warm sessions. Browser frame timings, input latency, long tasks, transient
memory and physical-device performance require measured validation.
