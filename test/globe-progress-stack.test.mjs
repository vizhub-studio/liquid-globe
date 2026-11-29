import test from "node:test";
import assert from "node:assert/strict";
import {
  createProgressStack,
  createProgressView,
  formatBytes,
  regionalRows,
  stageText,
} from "../quadstream-globe/src/globe/progress-stack.mjs";

function clock() {
  let time = 0,
    next = 1;
  const timers = new Map();
  return {
    now: () => time,
    setTimer(fn, ms) {
      const id = next++;
      timers.set(id, { fn, at: time + ms });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
    pending: () => timers.size,
    advance(ms) {
      const end = time + ms;
      for (;;) {
        const due = [...timers]
          .filter(([, t]) => t.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        time = due[1].at;
        due[1].fn();
      }
      time = end;
    },
  };
}
function make(options = {}) {
  const c = clock(),
    paints = [];
  const stack = createProgressStack({
    paint: (p) => paints.push(p),
    now: c.now,
    setTimer: c.setTimer,
    clearTimer: c.clearTimer,
    ...options,
  });
  return { c, paints, stack, last: () => paints.at(-1) };
}
const ids = (paint) => paint.rows.map((r) => r.id);

test("formatBytes and stageText", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1023), "1023 B");
  assert.equal(formatBytes(100 * 1024), "100 KB");
  assert.equal(formatBytes(1.5 * 1024 * 1024), "1.5 MB");
  assert.equal(formatBytes(NaN), "");
  assert.equal(stageText("Stage", { completed: 3, total: 10 }), "Stage · 3 / 10");
  assert.equal(stageText("Stage", { completed: 12, total: 10 }), "Stage · 10 / 10");
  assert.equal(stageText("Stage"), "Stage…");
  assert.equal(stageText("Stage", { completed: 3 }), "Stage…");
  const bytes = { completed: 1572864, total: 3145728, unit: "bytes" };
  assert.equal(stageText("Stage", bytes), "Stage · 1.5 MB / 3.0 MB");
  assert.equal(
    stageText("Stage", { completed: 1572864, unit: "bytes" }),
    "Stage · 1.5 MB",
  );
});

test("regionalRows maps layer phases to rows and skips inactive or finished layers", () => {
  const rows = regionalRows([
    { id: "inactive", active: false, phase: "downloading" },
    {
      id: "d",
      active: true,
      phase: "downloading",
      downloadProgress: { loaded: 1048576, total: 2097152 },
    },
    { id: "d2", active: true, phase: "downloading" },
    { id: "q", active: true, phase: "downloaded" },
    {
      id: "p",
      active: true,
      phase: "preparing",
      progress: { stage: "Construct topology" },
    },
    {
      id: "p2",
      active: true,
      phase: "preparing",
      progress: { stage: "Validate source", completed: 3, total: 9 },
    },
    {
      id: "r",
      active: true,
      phase: "reconstructing",
      progress: { stage: "stale", completed: 1, total: 2 },
    },
    { id: "e", active: true, phase: "error", error: "boom" },
    { id: "ok", active: true, phase: "ready" },
    { id: "idle", active: true, phase: "idle" },
  ]);
  assert.deepEqual(
    rows.map((r) => [r.id, r.kind, r.text]),
    [
      ["d", "progress", "d · Downloading · 1.0 MB / 2.0 MB"],
      ["d2", "progress", "d2 · Downloading…"],
      ["q", "queued", "q · Queued"],
      ["p", "progress", "p · Construct topology…"],
      ["p2", "progress", "p2 · Validate source · 3 / 9"],
      ["r", "progress", "r · Reconstructing…"],
      ["e", "error", "e · Failed: boom"],
    ],
  );
  assert.equal(rows[0].completed, 1048576);
  assert.equal(rows[0].total, 2097152);
  assert.equal(rows[4].completed, 3);
  assert.equal(rows[4].total, 9);
});

test("new rows appear on top and keep their place while updating", () => {
  const { c, stack, last } = make();
  stack.set("a", { text: "A" });
  stack.set("b", { text: "B" });
  c.advance(300);
  assert.deepEqual(ids(last()), ["b", "a"]);
  stack.set("a", { text: "A2" });
  c.advance(300);
  assert.deepEqual(ids(last()), ["b", "a"]);
  assert.equal(last().rows[1].text, "A2");
  stack.set("c", { text: "C" });
  c.advance(300);
  assert.deepEqual(ids(last()), ["c", "b", "a"]);
});

test("paints are throttled with the latest value winning", () => {
  const { c, paints, stack, last } = make();
  stack.set("a", { text: "text 0" });
  for (let i = 1; i < 10; i++) {
    c.advance(29);
    stack.set("a", { text: "text " + i });
  }
  assert.equal(paints.length, 1);
  c.advance(39);
  assert.equal(paints.length, 2);
  assert.equal(last().rows[0].text, "text 9");
});

test("an unchanged row does not repaint", () => {
  const { c, paints, stack } = make();
  stack.set("a", { text: "A", completed: 1, total: 2 });
  c.advance(1000);
  stack.set("a", { text: "A", completed: 1, total: 2 });
  assert.equal(paints.length, 1);
  assert.equal(c.pending(), 0);
});

test("removing a row hides it immediately and cancels the pending paint", () => {
  const { c, paints, stack, last } = make();
  stack.set("a", { text: "A" });
  stack.set("a", { text: "A2" });
  assert.equal(c.pending(), 1);
  stack.remove("a");
  assert.deepEqual(last().rows, []);
  assert.equal(c.pending(), 0);
  c.advance(1000);
  assert.equal(paints.length, 2);
});

test("finished rows linger as complete, then disappear; new data cancels the linger", () => {
  const { c, stack, last } = make();
  stack.set("a", { text: "A", completed: 5, total: 10 });
  c.advance(300);
  stack.finish("a");
  assert.equal(last().rows[0].kind, "done");
  assert.equal(last().rows[0].completed, last().rows[0].total);
  c.advance(599);
  assert.deepEqual(ids(last()), ["a"]);
  c.advance(1);
  assert.deepEqual(last().rows, []);

  stack.set("b", { text: "B" });
  c.advance(300);
  stack.finish("b");
  stack.set("b", { text: "B again" });
  c.advance(2000);
  assert.deepEqual(ids(last()), ["b"]);
  assert.equal(last().rows[0].kind, "progress");
});

test("a failed row is removed rather than lingering as complete", () => {
  const { c, stack, last } = make();
  stack.set("a", { kind: "error", text: "a · Failed" });
  c.advance(300);
  stack.finish("a");
  assert.deepEqual(last().rows, []);
});

test("sync lingers rows that completed and drops the rest at once", () => {
  const { c, stack, last } = make();
  stack.sync("regional", [
    { id: "a", text: "A" },
    { id: "b", text: "B" },
    { id: "c", text: "C" },
  ]);
  c.advance(300);
  assert.deepEqual(ids(last()), ["c", "b", "a"]);
  stack.sync("regional", [{ id: "a", text: "A" }], new Set(["b"]));
  assert.deepEqual(ids(last()), ["b", "a"]);
  assert.equal(last().rows[0].kind, "done");
  c.advance(600);
  assert.deepEqual(ids(last()), ["a"]);
});

test("startup and regional rows share the stack", () => {
  const { c, stack, last } = make();
  stack.set("startup", { text: "Preparing spherical geometry…" });
  c.advance(300);
  stack.sync("regional", [
    { id: "us-states", text: "us-states · Queued", kind: "queued" },
  ]);
  c.advance(300);
  assert.deepEqual(ids(last()), ["us-states", "startup"]);
  stack.sync("regional", []);
  assert.deepEqual(ids(last()), ["startup"]);
});

test("only the newest rows show, with a count of the rest", () => {
  const { c, stack, last } = make({ maxRows: 3 });
  for (const id of ["a", "b", "c", "d", "e"]) {
    stack.set(id, { text: id });
    c.advance(300);
  }
  assert.deepEqual(ids(last()), ["e", "d", "c"]);
  assert.equal(last().more, 2);
});

class FakeElement {
  constructor(tag, doc) {
    Object.assign(this, {
      tag,
      ownerDocument: doc,
      children: [],
      parent: null,
      dataset: {},
      attrs: {},
      hidden: false,
      textContent: "",
      className: "",
    });
  }
  append(...nodes) {
    for (const node of nodes) {
      node.remove();
      node.parent = this;
      this.children.push(node);
    }
  }
  insertBefore(node, ref) {
    node.remove();
    const at = ref ? this.children.indexOf(ref) : this.children.length;
    this.children.splice(at, 0, node);
    node.parent = this;
  }
  remove() {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  setAttribute(name, value) {
    this.attrs[name] = value;
  }
  removeAttribute(name) {
    delete this.attrs[name];
    if (name === "value") this.value = undefined;
  }
}

test("the view keeps one element per row, newest first, and hides when empty", () => {
  const doc = { createElement: (tag) => new FakeElement(tag, doc) };
  const container = new FakeElement("div", doc);
  const paint = createProgressView(container);
  const summary = container.children[0];
  const row = (id, text, extra = {}) => ({ id, kind: "progress", text, ...extra });
  const labels = () =>
    container.children
      .filter((child) => child.className === "progress-row")
      .map((child) => child.children[0].textContent);

  paint({ rows: [row("a", "A", { completed: 1, total: 4 })], more: 0 });
  assert.equal(container.hidden, false);
  assert.deepEqual(labels(), ["A"]);
  const aElement = container.children[1];
  assert.equal(aElement.children[1].value, 1);
  assert.equal(aElement.children[1].max, 4);
  assert.equal(summary.textContent, "Loading 1 item");

  paint({ rows: [row("b", "B"), row("a", "A2", { completed: 2, total: 4 })], more: 0 });
  assert.deepEqual(labels(), ["B", "A2"]);
  assert.equal(container.children[2], aElement, "existing row element is reused");
  assert.equal(container.children[1].children[1].value, undefined);
  assert.equal(summary.textContent, "Loading 2 items");

  paint({ rows: [{ ...row("b", "B failed"), kind: "error" }], more: 3 });
  assert.deepEqual(labels(), ["B failed"]);
  assert.equal(aElement.parent, null);
  const bElement = container.children[1];
  assert.equal(bElement.dataset.kind, "error");
  assert.equal(bElement.children[1].hidden, true);
  const last = container.children.at(-1);
  assert.equal(last.className, "progress-more");
  assert.equal(last.textContent, "+3 more");

  paint({ rows: [], more: 0 });
  assert.equal(container.hidden, true);
  assert.deepEqual(labels(), []);
  assert.equal(container.children.some((c) => c.className === "progress-more"), false);
  assert.equal(summary.textContent, "");
});
