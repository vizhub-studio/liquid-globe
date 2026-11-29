# Globe loading progress

The React globe (`quadstream-globe`) shows loading progress as a stack in the
lower-left corner. Startup work and every in-flight regional (drill-down) layer
each get a row; the newest row is on top and the stack grows upward.

## What is shown

| Source                    | Row text                                         | Bar                |
| ------------------------- | ------------------------------------------------ | ------------------ |
| Atlas download (startup)  | `Loading geometry · 1.2 MB / 3.4 MB`             | bytes              |
| Geometry build (startup)  | `Validate source · 37 / 177`, `Construct topology…` | counts or indeterminate |
| Regional layer downloading| `<layer id> · Downloading · 1.2 MB / 3.4 MB`     | bytes              |
| Regional layer waiting    | `<layer id> · Queued`                            | empty, dimmed      |
| Regional layer building   | `<layer id> · <stage> · n / N`                   | counts or indeterminate |
| Regional layer rebuilding LOD | `<layer id> · Reconstructing…`               | indeterminate      |
| Regional layer failed     | `<layer id> · Failed: <reason>`                  | none, red text     |

Labels are the layer ids exactly as the data provides them (`us-states`,
`us-counties-36`, ...); there is no friendlier naming.

Downloads run in parallel, but regional layers are *built* one at a time by a
single worker, nearest to the view first, so a typical drill-down shows several
`Downloading` rows, one `Preparing` row with a real bar, and the rest `Queued`.

A row that reaches `ready` stays for 600 ms as a full bar, then disappears. A
layer that is deactivated (the camera moved away) disappears immediately. Up to
8 rows are shown, with a `+N more` line after that.

## Timing

- Repaints are throttled to once per 300 ms. The first paint is immediate, later
  ones wait and show the latest value, so worker stage changes cannot make the
  box flicker. Hiding is always immediate.
- Download progress is reported by the source worker at most every 100 ms.
  Progress-only changes do not mark the scene dirty, so they never trigger a
  globe redraw.

## Download bytes

`geometry-cache.mjs` streams the response body when a caller passes an
`onProgress` callback and reports `{ loaded, total? }`. `total` comes from
`Content-Length`, which is the *encoded* size, while the stream yields *decoded*
bytes. When a compressed response overshoots `Content-Length`, `total` is dropped
and the row shows bytes only (an indeterminate bar). Callers that join an
in-flight download of the same URL receive progress too.

## Loading pulse

Polygons whose subdivisions are loading flash a light/dark overlay. Each polygon
now has its own rhythm: a period of 500 ms ±15 % and a phase offset, both derived
from a hash of its key (`CAN`, `USA:36`, ...). The values are fixed for the whole
load and across reloads (no per-frame randomness). `loadingPulseAlpha` accepts a
number (one shared beat, as before) or a `(key) => alpha` function. Reduced
motion keeps the static cue.

## Code

- `quadstream-globe/src/globe/progress-stack.mjs`: row model, throttling, DOM view
- `examples/globe/pulse.mjs`: per-polygon pulse timing
- Tests: `test/globe-progress-stack.test.mjs`, `test/globe-source-progress.test.mjs`,
  `test/globe-pulse.test.mjs`
