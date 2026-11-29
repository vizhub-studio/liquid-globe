# Consolidate historical implementations into archive

Status: implementation scope; not implemented.

## Objective

Make `quadstream-globe/` (React/Vite) the sole actively maintained globe application. Preserve the historical implementations in a single top-level `archive/` directory, outside active build, test, lint, format, serve and deployment paths. This is a standalone structural refactor based on main; no geometry or rendering behavior changes.

## Proposed layout

- `archive/Quadstream00/`, `archive/Quadstream01/`, `archive/Quadstream02/`: move the existing historical directories intact.
- `archive/legacy-java/`: move historical root `src/main/`, associated Eclipse configuration (`.classpath`, `.project`, `.settings/`) and tracked historical `target/` artifacts, preserving their relative paths and attribution.
- `archive/legacy-globe/`: move the non-React globe application (entry HTML, bootstrap and other legacy-only files).
- `archive/README.md`: record provenance, former locations, archived status and original licensing; archive is not maintained or supported.
- Keep modern TypeScript core, CLI, progressive planar map example, React globe and active tests outside archive.

## Implementation

1. Inventory the legacy globe's transitive dependencies. React currently imports shared renderer, navigation, workers, geometry, source loading and regional code from `examples/globe/`. Move live shared code into the canonical React globe source tree, including required data and worker assets; migrate all live imports, relative paths, Vite assets, tests and tooling. Archive the legacy-only remainder. Do not duplicate active shared modules into a second maintained implementation.
2. Move the historical trees with Git-recognizable renames, retaining original notices and licenses. Update historical paths in `docs/HISTORY.md` and other live references. Do not silently relicense historical code.
3. Remove root `dev:legacy` and `demo:globe` scripts and React `test:baseline` legacy script. Audit **all** npm scripts (root and nested active manifests), including indirect shell/script dependencies: no active npm script may invoke, serve, build, test, format or otherwise depend on archived code. Retire or repoint legacy-only browser commands (including root `test:globe:browser`) and baseline tooling; retain canonical React browser coverage. Remove legacy globe routes/allowlists from the progressive map server, keeping the planar map example intact. Archive or retire legacy-only benchmarks, profiling and screenshots; repoint useful ones to React.
4. Preserve unique regression scenarios by moving them into canonical React tests before retiring redundant legacy runs. Existing shared browser suite and fixtures remain active and independent of archive. Update root and React Playwright configs, CI workflows, lint/format ignores, TS/build and packaging boundaries as needed. Keep GitHub Pages publishing only the React globe. Ensure archived content is neither traversed by active CI nor included in npm package output.
5. Update root and React READMEs, contribution/runbook documentation and active plans to identify one canonical globe and no supported legacy commands. Correct historical references without rewriting historical content unnecessarily.

## Acceptance criteria

- All historical implementation directories are under archive; original attribution and tracked historical files preserved.
- No active imports, npm scripts (direct or indirect), CI jobs, dev-server routes, builds, lint/format tasks or test runs depend on archive.
- React/Vite globe remains the default development and deployed application with unchanged visible behavior, loading, subdivisions, navigation, rendering and worker functionality.
- Progressive map and core library/CLI remain functional; npm package public API and package contents unchanged.
- Unique legacy regression coverage is retained in the canonical suite; redundant legacy parity/baseline runs retired.
- Validate root typecheck/unit tests, lint, npm package validation, React check/build, canonical Chromium/WebKit browser tests and Pages smoke test; audit references to old paths and archive dependencies.
- No algorithm, feature, styling, API or dependency changes beyond what is strictly necessary for relocation and cleanup.

## Out of scope

Color encoding changes, geometry algorithm improvements, new features, npm release, and removal of historical source from Git history.

## Implementation note

Exact shared-module destination paths and legacy-only file inventory should be determined from the transitive dependency graph during implementation. This scope commit does not move files or alter scripts yet.
