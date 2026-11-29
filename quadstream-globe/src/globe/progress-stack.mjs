// Stacked loading progress for the globe: startup work plus every in-flight
// regional (drill-down) layer. The model (createProgressStack) is DOM-free and
// takes injectable timers so it can be tested in Node; createProgressView is the
// thin DOM painter.
const KiB = 1024,
  MiB = KiB * KiB;

export const PROGRESS_PAINT_MS = 300;
export const PROGRESS_LINGER_MS = 600;
export const PROGRESS_MAX_ROWS = 8;

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < KiB) return bytes + " B";
  if (bytes < MiB) return Math.round(bytes / KiB) + " KB";
  return (bytes / MiB).toFixed(1) + " MB";
}

// "Stage · 3 / 10", "Stage · 1.2 MB / 3.4 MB", "Stage · 1.2 MB" or "Stage…".
export function stageText(stage, { completed, total, unit } = {}) {
  const format = unit === "bytes" ? formatBytes : String;
  if (Number.isFinite(completed) && Number.isFinite(total) && total > 0)
    return `${stage} · ${format(Math.min(completed, total))} / ${format(total)}`;
  if (unit === "bytes" && Number.isFinite(completed))
    return `${stage} · ${format(completed)}`;
  return stage + "…";
}

// regional.status() entries -> rows for the layers that are loading right now.
// Labels are the layer ids as they come; no friendlier naming.
export function regionalRows(statuses) {
  const rows = [];
  for (const s of statuses) {
    if (!s.active) continue;
    const label = (text) => `${s.id} · ${text}`;
    if (s.phase === "downloading") {
      const { loaded, total } = s.downloadProgress ?? {};
      rows.push({
        id: s.id,
        kind: "progress",
        text: label(
          stageText("Downloading", { completed: loaded, total, unit: "bytes" }),
        ),
        completed: loaded,
        total,
      });
    } else if (s.phase === "downloaded") {
      rows.push({ id: s.id, kind: "queued", text: label("Queued") });
    } else if (s.phase === "preparing") {
      const p = s.progress;
      rows.push({
        id: s.id,
        kind: "progress",
        text: label(stageText(p?.stage ?? "Preparing", p)),
        completed: p?.completed,
        total: p?.total,
      });
    } else if (s.phase === "reconstructing") {
      rows.push({
        id: s.id,
        kind: "progress",
        text: label("Reconstructing…"),
      });
    } else if (s.phase === "error") {
      const reason = s.error ? ": " + String(s.error).slice(0, 80) : "";
      rows.push({ id: s.id, kind: "error", text: label("Failed" + reason) });
    }
  }
  return rows;
}

const sameRow = (a, b) =>
  a.kind === b.kind &&
  a.text === b.text &&
  a.completed === b.completed &&
  a.total === b.total;
const publicRow = ({ id, kind, text, completed, total }) => ({
  id,
  kind,
  text,
  completed,
  total,
});

// Keyed rows, newest first. A new row appears at the top and keeps its place
// while it updates. Paints are throttled: the first is immediate, later ones
// wait out `paintMs` with the latest value winning. Hiding a row is immediate.
export function createProgressStack({
  paint,
  now = () => performance.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (timer) => clearTimeout(timer),
  paintMs = PROGRESS_PAINT_MS,
  lingerMs = PROGRESS_LINGER_MS,
  maxRows = PROGRESS_MAX_ROWS,
} = {}) {
  const rows = new Map(),
    lingers = new Map(),
    groups = new Map();
  let seq = 0,
    timer = 0,
    lastPaint = -Infinity,
    disposed = false;
  function flush() {
    if (timer) {
      clearTimer(timer);
      timer = 0;
    }
    lastPaint = now();
    const ordered = [...rows.values()].sort((a, b) => b.seq - a.seq);
    paint({
      rows: ordered.slice(0, maxRows).map(publicRow),
      more: Math.max(0, ordered.length - maxRows),
    });
  }
  function requestPaint() {
    if (disposed || timer) return;
    const wait = paintMs - (now() - lastPaint);
    if (wait <= 0) flush();
    else
      timer = setTimer(() => {
        timer = 0;
        flush();
      }, wait);
  }
  function cancelLinger(id) {
    const pending = lingers.get(id);
    if (pending === undefined) return;
    clearTimer(pending);
    lingers.delete(id);
  }
  function removeQuiet(id) {
    cancelLinger(id);
    return rows.delete(id);
  }
  function set(id, row) {
    if (disposed) return;
    cancelLinger(id);
    const prev = rows.get(id);
    const next = {
      id,
      kind: row.kind ?? "progress",
      text: row.text,
      completed: row.completed,
      total: row.total,
    };
    if (prev && sameRow(prev, next)) return;
    rows.set(id, { ...next, seq: prev?.seq ?? ++seq });
    requestPaint();
  }
  function remove(id) {
    if (removeQuiet(id)) flush();
  }
  function finish(id) {
    const prev = rows.get(id);
    if (!prev || lingers.has(id)) return;
    if (prev.kind === "error") {
      remove(id);
      return;
    }
    rows.set(id, { ...prev, kind: "done", completed: 1, total: 1 });
    lingers.set(
      id,
      setTimer(() => {
        lingers.delete(id);
        remove(id);
      }, lingerMs),
    );
    requestPaint();
  }
  // Replace one group's rows (e.g. all regional layers). Rows that vanished
  // linger when `done` says they completed, and disappear at once otherwise.
  function sync(group, next, done = new Set()) {
    const before = groups.get(group) ?? new Set(),
      present = new Set();
    for (const row of next) {
      present.add(row.id);
      set(row.id, row);
    }
    let removed = false;
    for (const id of before) {
      if (present.has(id)) continue;
      if (done.has(id)) finish(id);
      else removed = removeQuiet(id) || removed;
    }
    groups.set(group, present);
    if (removed) flush();
  }
  function dispose() {
    disposed = true;
    if (timer) clearTimer(timer);
    timer = 0;
    for (const pending of lingers.values()) clearTimer(pending);
    lingers.clear();
    rows.clear();
  }
  return { set, remove, finish, sync, dispose };
}

// DOM painter: one keyed element per row, newest first, after a screen-reader
// summary that only changes when the number of rows does.
export function createProgressView(container) {
  const doc = container.ownerDocument;
  const entries = new Map();
  let serial = 0,
    lastCount = -1;
  const summary = doc.createElement("p");
  summary.className = "sr-only";
  summary.setAttribute("role", "status");
  summary.setAttribute("aria-live", "polite");
  const more = doc.createElement("div");
  more.className = "progress-more";
  container.append(summary);
  function create(id) {
    const row = doc.createElement("div"),
      label = doc.createElement("label"),
      bar = doc.createElement("progress"),
      barId = "progress-bar-" + ++serial;
    row.className = "progress-row";
    bar.id = barId;
    label.htmlFor = barId;
    row.append(label, bar);
    const entry = { row, label, bar };
    entries.set(id, entry);
    return entry;
  }
  return function paint({ rows, more: hiddenCount }) {
    container.hidden = rows.length === 0;
    const seen = new Set();
    rows.forEach((row, index) => {
      seen.add(row.id);
      const entry = entries.get(row.id) ?? create(row.id),
        at = container.children[index + 1] ?? null;
      if (at !== entry.row) container.insertBefore(entry.row, at);
      entry.row.dataset.kind = row.kind;
      entry.label.textContent = row.text;
      if (Number.isFinite(row.completed) && row.total > 0) {
        entry.bar.max = row.total;
        entry.bar.value = Math.min(row.completed, row.total);
      } else entry.bar.removeAttribute("value");
      entry.bar.hidden = row.kind === "error";
    });
    for (const [id, entry] of entries)
      if (!seen.has(id)) {
        entry.row.remove();
        entries.delete(id);
      }
    if (hiddenCount > 0) {
      more.textContent = `+${hiddenCount} more`;
      container.append(more);
    } else more.remove();
    const count = rows.length + hiddenCount;
    if (count !== lastCount) {
      lastCount = count;
      summary.textContent = count
        ? `Loading ${count} item${count === 1 ? "" : "s"}`
        : "";
    }
  };
}
