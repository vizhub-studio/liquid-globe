import { LAND_MIN_ZOOM } from "./continents.mjs";
import { rawLevelForZoom, quantizeAutoLevel, MAX_LEVEL as MAX_GEOMETRY_LEVEL } from "./lod.mjs";
import { orthographicViewCone } from "./cull.mjs";
import {
  createGeographicFocus,
  createSubdivisionAvailability,
  createUnavailableSubdivisionCue,
} from "./geographic-focus.mjs";
import {
  createGlobeInteraction,
  attachGlobeInteraction,
  createKeyboardControls,
  attachKeyboardControls,
  resizedView,
} from "./interaction.mjs";
import { createCamera } from "./physics.mjs";
import { MIN_AUTO_LEVEL } from "./lod.mjs";
import { createGlobeRenderer, subdivisionPulseAlpha } from "./map.mjs";
import { createMinimapRenderer } from "./minimap.mjs";
import { GlobeWorkerClient } from "./client.mjs";
import { createAtlasSession, createAtlasUpgrade } from "./atlas-session.mjs";
import { fixture } from "./fixture.mjs";
import { createSourceClient } from "./source-client.mjs";
import { regionalConfig, loadRegionalCatalog } from "./regional.mjs";
import { createSharedRegionalLayers } from "./shared-regional.mjs";
const $ = (id) => document.getElementById(id),
  canvas = $("globe"),
  miniCanvas = $("minimap"),
  status = $("status"),
  ctx = canvas.getContext("2d"),
  miniCtx = miniCanvas?.getContext("2d");
// ?clip=0 restores whole-feature culling only, for A/B comparison.
const clipEnabled = new URLSearchParams(location.search).get("clip") !== "0";
const draw = createGlobeRenderer(globalThis.d3, ctx, {
  cull: true,
  clip: clipEnabled,
  onQuadtreeStats: () => diagnostics(),
});
const drawMinimap = miniCanvas
  ? createMinimapRenderer(globalThis.d3, miniCtx)
  : null;
const state = {
  rotation: [0, -20, 0],
  interacting: false,
  ...resizedView({}, canvas.clientWidth, canvas.clientHeight),
};
const NAV_DEFAULTS = {
    smooth: true,
    response: 300,
    damping: 1,
    zoom: 1,
    flyPan: 600,
    flyZoom: 1,
    drag: 5,
  },
  NAV_SLIDERS = [
    ["response", "nav-response"],
    ["damping", "nav-damping"],
    ["zoom", "nav-zoom"],
    ["flyPan", "nav-fly-pan"],
    ["flyZoom", "nav-fly-zoom"],
    ["drag", "nav-drag"],
  ];
const nav = (() => {
  const params = new URLSearchParams(location.search),
    reduced = globalThis.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
  const merged = {
    ...NAV_DEFAULTS,
    ...(reduced ? { smooth: false } : {}),
  };
  // ?smooth=0 / ?smooth=1 overrides the default for A/B and tests.
  if (params.has("smooth")) merged.smooth = params.get("smooth") !== "0";
  return merged;
})();
const reducedMotion = Boolean(
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
);
const camera = createCamera({
  limits: { zMin: Math.log(0.6), zMax: Math.log(256) },
  responseMs: nav.response,
  damping: nav.damping,
});
let original,
  continent,
  minimapFrame,
  frame,
  latest,
  quadtree = [],
  epoch = 0,
  raf = 0,
  ready = false,
  sourceName = "auto",
  selectedFile = null,
  activeSession,
  initialSession,
  disposed = false;
const geometryCache = createSourceClient(
  new Worker(new URL("./source-worker.mjs", import.meta.url), {
    type: "module",
  }),
);
const regional = createSharedRegionalLayers({
  prefetchSource: (url) => geometryCache.prefetch(url),
  connectSource: (url, onError, cacheOnly) =>
    geometryCache.connect(url, onError, cacheOnly),
  configs: regionalConfig({
    counties: new URLSearchParams(location.search).get("counties") !== "0",
  }),
  createWorker: () =>
    new Worker(new URL("./regional-worker.mjs", import.meta.url), {
      type: "module",
    }),
  onChange: schedule,
});
const internationalEnabled =
  new URLSearchParams(location.search).get("international") !== "0";
const availability = createSubdivisionAvailability({ internationalEnabled });
const unavailableCue = createUnavailableSubdivisionCue();
const focusResolver = createGeographicFocus(globalThis.d3.geoContains);
let focus = null,
  unavailableSubdivision = null,
  subdivisionDisplayEnabled = false;
if (internationalEnabled) {
  loadRegionalCatalog(geometryCache.fetch)
    .then((catalog) => {
      if (!disposed) {
        availability.setCountries(
          catalog.filter((r) => r.level === "ADM1").map((r) => r.iso),
        );
        regional.addConfigs(
          regionalConfig({
            catalog,
            counties:
              new URLSearchParams(location.search).get("counties") !== "0",
          }),
        );
      }
    })
    .catch((error) =>
      console.warn("International boundaries unavailable", error),
    );
}
let drawStats = null,
  lineStats = {};
let requests = 0,
  frameMs = 0,
  atlasBytes = 0;
function setStatus(text, phase) {
  status.textContent = text;
  status.dataset.phase = phase;
}
const bundledAtlas = () => !selectedFile && ["auto", "50m", "110m"].includes(sourceName);
const desiredTier = () => continent?.tier ?? "country";
const renderedTier = () => continent?.renderedTier($("mode").value === "original") ?? "country";
const activeFrame = () => renderedTier() !== "country" ? continent?.frameFor(renderedTier()) : frame;
const activeTarget = () => desiredTier() !== "country" ? continent?.target : latest?.target;
function syncTierStatus() {
  if (!ready || desiredTier() === "country") return;
  const originalMode = $("mode").value === "original";
  const selected = desiredTier();
  const complete = renderedTier() === selected && (originalMode
    ? !!continent.originalFor(selected)
    : continent.frameFor(selected)?.level === continent.target);
  if (complete) {}
  setStatus(complete ? "Ready · " + selected + " · LOD " + continent.target : "Preparing " + selected + "…",
    complete ? "ready" : "loading");
}
function diagnostics() {
  const frame = activeFrame();
  const qt = draw.quadtreeStats();
  const reduction = frame?.sourceVertices
    ? 100 * (1 - frame.vertices / frame.sourceVertices)
    : 0;
  $("diagnostics").textContent = [
    "Requested LOD: " +
      (activeTarget() ?? "—") +
      " | rendered: " +
      (frame?.level ?? "—"),
    "Geography tier: " + desiredTier() + " | rendered: " + renderedTier() +
      (continent?.continentError ? " | continent fallback: " + continent.continentError : "") +
      (continent?.landError ? " | land fallback: " + continent.landError : ""),
    "Raw LOD: " + (ready ? rawLevelForView().toFixed(2) : "—"),
    "Effective LOD(s): " + (frame?.effectiveLevels?.join(", ") || "—"),
    "Vertices: " +
      (frame ? frame.vertices + " / " + frame.sourceVertices : "—") +
      " (" +
      reduction.toFixed(1) +
      "% reduction)",
    "Source fallback features: " +
      (frame?.unavailable ?? "—") +
      " | fallback groups: " +
      (frame?.fallbackGroups ?? "—") +
      " | invalid groups: " +
      (frame?.invalidGroups ?? "—") +
      " | strict-validator groups: " +
      (frame?.validatorInvalidGroups ?? "—"),
    "Build: " +
      (frame?.buildMs?.toFixed(1) ?? "—") +
      " ms | query: " +
      (frame?.queryMs?.toFixed(1) ?? "—") +
      " ms",
    "Last draw: " +
      frameMs.toFixed(1) +
      " ms | draw-only FPS estimate: " +
      (frameMs > 0 ? (1000 / frameMs).toFixed(1) : "—"),
    "Drawn: " +
      (drawStats
        ? drawStats.vertices +
          " / " +
          drawStats.sourceVertices +
          " vertices, " +
          drawStats.features +
          " / " +
          drawStats.sourceFeatures +
          " features (" +
          drawStats.mode +
          "; rings kept " +
          drawStats.rings.kept +
          ", clipped " +
          drawStats.rings.clipped +
          ", wrapped " +
          drawStats.rings.wrapped +
          ", dropped " +
          drawStats.rings.dropped +
          ")"
        : "—"),
    "Line visibility: " + JSON.stringify(lineStats),
    "Ring stream (last clip build): " +
      (drawStats?.stream
        ? drawStats.stream.classified +
          " classified, " +
          drawStats.stream.inside +
          " inside, " +
          drawStats.stream.outside +
          " outside"
        : "—"),
    "Quadtree overlay: " +
      (qt
        ? qt.indexed +
          "/" +
          qt.total +
          " indexed; " +
          qt.occupied +
          " unique; " +
          qt.visited +
          " visited; " +
          qt.pruned +
          " subtrees pruned; " +
          qt.rendered +
          " rendered; " +
          qt.edgesRejected +
          " edge-empty; geometry " +
          qt.geometryMs.toFixed(1) +
          " ms; completion " +
          (qt.completionMs?.toFixed(1) ?? "pending") +
          " ms"
        : "—"),
    "Atlas payload: " + atlasBytes + " bytes | geometry queries: " + requests,
    "Atlas: " + (activeSession?.resolution ?? sourceName) + " | " + upgrade.phase +
      (upgrade.error ? " | Upgrade failed: " + upgrade.error : ""),
    "Geometry cache: " +
      JSON.stringify({ ...geometryCache.stats(), byUrl: undefined }),
    "Regional cache: " + JSON.stringify(regional.cacheStats()),
    "Regional layers: " +
      regional
        .status()
        .map(
          (s) =>
            s.id +
            ": " +
            s.phase +
            (s.warning || s.error ? " (" + (s.warning || s.error) + ")" : ""),
        )
        .join(" | "),
    ...(frame?.reasons ?? []),
  ].join("\n");
  // Inspectable state for accessibility diagnostics and deterministic browser tests.
  Object.assign(canvas.dataset, {
    rotation: JSON.stringify(state.rotation),
    scale: String(state.scale),
    moving: String(moving),
    goalScale: String(goalView(false).scale),
    goalRotation: JSON.stringify(goalView(false).rotation),
    thrusting: String(camera.thrusting),
    initialScale: String(state.initialScale),
    interacting: String(state.interacting),
    requests: String(requests),
    renderedLevel: String(frame?.level ?? ""),
    targetLevel: String(activeTarget() ?? ""),
    atlasResolution: ready ? activeSession?.resolution ?? "" : "",
    atlasSelection: selectedFile ? "custom" : sourceName,
    atlasUpgrade: upgrade.phase,
    atlasUpgradeError: upgrade.error,
    atlasWorkers: String(atlasWorkers),
    peakAtlasWorkers: String(peakAtlasWorkers),
    firstInteractiveMs: String(upgrade.firstMs ?? ""),
    fullResolutionMs: String(upgrade.fullMs ?? ""),
    requestedTier: desiredTier(),
    renderedTier: renderedTier(),
    minimapTier: renderedTier(),
    rawLevel: ready ? String(rawLevelForView()) : "",
    continentError: continent?.continentError ?? "",
    landError: continent?.landError ?? "",
    landSourceFallback: String(Boolean(continent?.landSourceFallback)),
    continentSourceFallback: String(Boolean(continent?.continentSourceFallback)),
    vertices: String(frame?.vertices ?? ""),
    drawnVertices: String(drawStats?.vertices ?? ""),
    drawMode: drawStats?.mode ?? "cull-only",
    hiddenPolygons: String(frame?.hiddenPolygons ?? 0),
    hiddenRings: String(frame?.hiddenRings ?? 0),
    clipRebuilt: String(drawStats?.rebuilt ?? ""),
    sourceVertices: String(frame?.sourceVertices ?? ""),
    mode: $("mode").value,
    quadtreeStats: JSON.stringify(qt ?? null),
    lineStats: JSON.stringify(lineStats),
    regionalLayers: JSON.stringify(regional.status()),
    geometryCache: JSON.stringify({
      downloads: geometryCache.stats(),
      regional: regional.cacheStats(),
    }),
  });
}
// Single frame scheduler: at most one rAF is outstanding, each frame advances
// the camera (if moving) and draws once; idle and clean means no frames.
let moving = false,
  lastTime = 0,
  drawSkipped = false;
// While moving, a draw that overruns this budget is followed by a skipped
// draw; physics still advances every frame and the settled frame always draws.
const MOTION_DRAW_BUDGET_MS = 12;
// Keyboard flight keeps continuous control under reduced motion but has no
// acceleration ramp or coasting.
function applyTuning() {
  camera.setTuning({
    pan: nav.flyPan,
    zoom: nav.flyZoom * Math.LN2,
    drag: nav.drag,
    instant: reducedMotion || !nav.smooth,
  });
}
applyTuning();
camera.setGoal({ lat: state.rotation[1] });
camera.snap();
function goalView(advance = true) {
  // Thrust-owned channels track the rendered camera, so bring it up to date.
  if (advance) advanceCamera();
  return {
    ...state,
    rotation: [camera.goal[0], camera.goal[1], state.rotation[2]],
    scale: state.initialScale * Math.exp(camera.goal[2]),
  };
}
function syncState() {
  const scale = state.initialScale * Math.exp(camera.pos[2]),
    scaleChanged = scale !== state.scale;
  state.rotation = [camera.pos[0], camera.pos[1], state.rotation[2]];
  state.scale = scale;
  // LOD follows the rendered camera, never the goal.
  if (scaleChanged) requestLevel();
}
function advanceCamera() {
  if (!moving) return;
  const now = performance.now();
  camera.advance(Math.max(0, now - lastTime) / 1000);
  lastTime = now;
  const degPerPx = 180 / Math.PI / state.scale;
  if (
    camera.isSettled({
      angle: 0.2 * degPerPx,
      angleVel: degPerPx,
      zoom: 0.2 / state.scale,
      zoomVel: 1 / state.scale,
    })
  ) {
    camera.snap();
    moving = false;
  }
  syncState();
}
let sceneDirty = true,
  lastPulseDraw = -Infinity,
  lastPulseAlpha = 0;
let loadingParents = [],
  overlays = [];
function schedule(dirty = true) {
  if (dirty) {
    sceneDirty = true;
  }
  if (raf || disposed) return;
  raf = requestAnimationFrame((time) => {
    raf = 0;
    const wasMoving = moving;
    advanceCamera();
    const refresh = sceneDirty || wasMoving || moving;
    drawSkipped = moving && frameMs > MOTION_DRAW_BUDGET_MS && !drawSkipped;
    if (!drawSkipped && (refresh || time - lastPulseDraw >= 50)) {
      sceneDirty = false;
      lastPulseDraw = time;
      render(refresh, time);
    }
    if (
      moving ||
      sceneDirty ||
      (!reducedMotion && loadingParents.length) ||
      unavailableSubdivision?.pending
    )
      schedule(false);
  });
}
function render(refresh, time) {
  {
    if (maybePromote()) refresh = true;
    const start = performance.now();
    const inRollup = renderedTier() !== "country";
    const visibleOriginal = inRollup ? continent.originalFor(renderedTier()) : original;
    const visibleFrame = activeFrame();
    const activeGeojson = !ready ? null :
      $("mode").value === "original" ? visibleOriginal : visibleFrame?.geojson;
    const minimapGeojson = inRollup ? activeGeojson : minimapFrame?.geojson ?? null;
    const viewState = { ...state, viewCone: orthographicViewCone(state) };
    if (refresh) {
      subdivisionDisplayEnabled =
        ready &&
        Boolean(activeGeojson) &&
        desiredTier() === "country" && !inRollup &&
        !selectedFile &&
        sourceName !== "fixture";
      focus = subdivisionDisplayEnabled
        ? focusResolver.resolve(viewState)
        : null;
      overlays = regional.update(viewState, {
        enabled: subdivisionDisplayEnabled,
        original: $("mode").value === "original",
        level: targetLevelForView(),
      });
      loadingParents = regional.loadingParents();
    }
    const previousUnavailable = unavailableSubdivision;
    unavailableSubdivision = unavailableCue.update(
      focus,
      availability,
      time,
      reducedMotion,
    );
    const pulseAlpha = loadingParents.length
      ? subdivisionPulseAlpha(time, reducedMotion)
      : 0;
    // The loading cue is a step function, not a continuous animation.
    // Poll its phase without repainting an identical base every 50 ms.
    if (
      !refresh &&
      pulseAlpha === lastPulseAlpha &&
      previousUnavailable?.country === unavailableSubdivision?.country &&
      previousUnavailable?.alpha === unavailableSubdivision?.alpha
    )
      return;
    lastPulseAlpha = pulseAlpha;
    const drawn = draw(
      {
        ...viewState,
        subdivisionCountries: subdivisionDisplayEnabled
          ? availability.countries()
          : undefined,
        unavailableSubdivision,
        loadingParents,
        loadingPulseAlpha: pulseAlpha,
        // Cheap path (no glow) while the camera is moving or being driven.
        interacting: state.interacting || moving,
        showQuadtree: desiredTier() === "country" && !inRollup && $("show-quadtree").checked,
        quadtreeLevel:
          $("mode").value === "original"
            ? Number.MAX_SAFE_INTEGER
            : (frame?.level ?? 0),
      },
      activeGeojson,
      visibleOriginal,
      inRollup ? [] : quadtree,
      overlays,
    );
    drawStats = drawn.stats;
    lineStats = drawn.lineStats;
    if (refresh)
      drawMinimap?.(
        {
          ...viewState,
          miniSize: 160,
        },
        minimapGeojson,
        drawn.visible,
      );
    frameMs = performance.now() - start;
    if (activeGeojson?.features?.length) upgrade.painted();
    if (refresh) diagnostics();
  }
}
function pinnedLevel() {
  const p = new URLSearchParams(location.search).get("lod");
  if (p !== null && p.trim() !== "" && Number.isFinite(Number(p)))
    return Math.max(0, Math.min(MAX_GEOMETRY_LEVEL, Number(p)));
}
function rawLevelForView() {
  const pinned = pinnedLevel();
  if (pinned !== undefined) return pinned;
  const base = Number($("level").value);
  const ratio = state.initialScale > 0 ? state.scale / state.initialScale : 1;
  return rawLevelForZoom(base, ratio);
}
function targetLevelForView() {
  return quantizeAutoLevel(Math.max(MIN_AUTO_LEVEL,
    Math.min(MAX_GEOMETRY_LEVEL, rawLevelForView())));
}
function requestLevel() {
  if (!ready || !latest) return;
  const targetLevel = Number($("level").value);
  $("level-value").value = targetLevel;
  $("level-value").textContent = targetLevel;
  continent?.select(rawLevelForView(), pinnedLevel() !== undefined);
  if (desiredTier() !== "country") {
    syncTierStatus();
    return;
  }
  if ($("mode").value === "original") {
    setStatus("Original geometry", "ready");
    return;
  }
  const level = targetLevelForView();
  if (latest.target !== level) {
    setStatus("Refining geometry…", "loading");
    void latest.select(level);
  } else if (frame?.level === level) {
    setStatus("Ready · countries · LOD " + level, "ready");
  }
}
function update(patch, { near = false } = {}) {
  if ("interacting" in patch) state.interacting = patch.interacting;
  if (patch.rotation || patch.scale !== undefined) {
    advanceCamera(); // advance to the event time before moving the goal
    const [lon, lat, roll] = patch.rotation ?? [];
    const z =
      patch.scale !== undefined
        ? Math.log(patch.scale / state.initialScale)
        : undefined;
    if (roll !== undefined)
      state.rotation = [...state.rotation.slice(0, 2), roll];
    if (near && lon !== undefined) camera.setGoalNear(lon, lat, z);
    else camera.setGoal({ lon, lat, z });
    if (nav.smooth) {
      if (!moving) {
        moving = true;
        lastTime = performance.now();
      }
    } else camera.snap();
    syncState();
  }
  schedule();
}
const gesture = createGlobeInteraction({
  getMinZoom: () => bundledAtlas() ? LAND_MIN_ZOOM : 0.6,
  getState: goalView,
  getRenderedState: () => {
    advanceCamera();
    return state;
  },
  update,
  getSensitivity: () => nav,
  onActive: (v) => update({ interacting: v }),
});
const detach = attachGlobeInteraction(canvas, gesture);
function resize() {
  const width = canvas.clientWidth,
    height = canvas.clientHeight,
    dpr = window.devicePixelRatio || 1;
  if (!width || !height) return;
  Object.assign(state, resizedView(state, width, height), { dpr });
  camera.setInitialScale(state.initialScale);
  canvas.width = Math.max(1, Math.round(width * dpr));
  canvas.height = Math.max(1, Math.round(height * dpr));
  if (miniCanvas) {
    miniCanvas.width = Math.max(1, Math.round(160 * dpr));
    miniCanvas.height = Math.max(1, Math.round(160 * dpr));
  }
  gesture.rebase();
  schedule();
  requestLevel();
}
const observer = new ResizeObserver(resize);
observer.observe(canvas);
resize();
function reset() {
  update({ rotation: [0, -20, 0], scale: state.initialScale }, { near: true });
  gesture.rebase();
}
canvas.addEventListener("keydown", (e) => {
  if (["+", "=", "-"].includes(e.key)) {
    e.preventDefault();
    gesture.wheel(e.key === "-" ? 120 : -120);
  }
});
function startMoving() {
  if (!moving) {
    moving = true;
    lastTime = performance.now();
  }
  schedule();
}
const keyboard = createKeyboardControls({
  onThrust(thrust) {
    advanceCamera(); // advance to the event time before changing thrust
    camera.setThrust(thrust);
    startMoving();
  },
  onBrake() {
    camera.brake();
    moving = false;
    syncState();
    schedule();
  },
  onReset: reset,
});
const detachKeyboard = attachKeyboardControls(window, keyboard);
// Deterministic hook for browser tests: jump the camera without animation.
globalThis.globeDebug = {
  cacheStats: () => ({
    downloads: geometryCache.stats(),
    regional: regional.cacheStats(),
  }),
  setView({ rotation, scale }) {
    camera.brake();
    moving = false;
    camera.setGoal({
      lon: rotation[0],
      lat: rotation[1],
      z: Math.log(scale / state.initialScale),
    });
    camera.snap();
    syncState();
    schedule();
  },
};
function error(e) {
  setStatus("Geometry error: " + (e.message ?? e), "error");
  schedule();
}
function viewForAtlas() {
  return { raw: rawLevelForView(), pinned: pinnedLevel() !== undefined,
    level: targetLevelForView(), original: $("mode").value === "original" };
}
let atlasWorkers = 0, peakAtlasWorkers = 0;
function countedClient(worker) {
  const client = new GlobeWorkerClient(worker);
  atlasWorkers++;
  peakAtlasWorkers = Math.max(peakAtlasWorkers, atlasWorkers);
  const dispose = client.dispose.bind(client);
  client.dispose = (reason) => {
    if (!client.closed) atlasWorkers--;
    dispose(reason);
  };
  return client;
}
function makeAtlas(resolution, background = false) {
  const id = epoch;
  const file = selectedFile;
  const atlas = resolution === "110m" || resolution === "50m";
  return createAtlasSession({
    resolution, d3: globalThis.d3, prewarm: !background,
    createClient: () => countedClient(new Worker(new URL("./worker.mjs", import.meta.url), { type: "module" })),
    connectAtlas: atlas ? (onError) => geometryCache.connect("../../node_modules/visionscarto-world-atlas/world/" + resolution + ".json", onError) : undefined,
    loadCustom: async () => {
      if (!file) return { source: fixture, bytes: 0 };
      const text = await file.text();
      return { source: JSON.parse(text), bytes: new TextEncoder().encode(text).length };
    },
    
    onRequest: () => { if (id === epoch && !disposed) requests++; },
    onChange: (session) => {
      if (id !== epoch || disposed) return;
      if (session === activeSession && ready) {
        frame = session.frame;
        
        requestLevel();
      }
      if (session === activeSession || session === upgrade.candidate) schedule();
    },
    onError: (session, reason) => {
      if (id !== epoch || disposed) return;
      if (session === activeSession && desiredTier() === "country" &&
          $("mode").value === "liquid-globe") error(reason);
      else upgrade.candidateFailed(session, reason);
    },
  });
}
const upgrade = createAtlasUpgrade({
  queue: (fn) => requestAnimationFrame(fn),
  cancel: (id) => cancelAnimationFrame(id),
  start: () => makeAtlas("50m", true),
  changed: () => schedule(),
});
function activate(session) {
  const previous = activeSession;
  activeSession = session;
  original = session.original;
  continent = session.geography;
  frame = session.frame;
  minimapFrame = session.minimapFrame;
  latest = session.latest;
  quadtree = session.quadtree;
  atlasBytes = session.bytes;
  focusResolver.setCountries(original.features);
  draw.cancelQuadtree();
  ready = true;
  previous?.dispose();
  session.geography?.activate();
  
  requestLevel();
  schedule();
}
function maybePromote() {
  if (!ready || disposed) return;
  const candidate = upgrade.promote(viewForAtlas(), continent?.requestedTier);
  if (candidate) { activate(candidate); return true; }
}
async function init() {
  draw.cancelQuadtree();
  const id = ++epoch;
  ready = false;
  upgrade.reset(!selectedFile && sourceName === "auto");
  initialSession?.dispose();
  initialSession = undefined;
  activeSession?.dispose();
  activeSession = undefined;
  peakAtlasWorkers = atlasWorkers;
  camera.setLimits({ zMin: Math.log(bundledAtlas() ? LAND_MIN_ZOOM : 0.6) });
  syncState();
  gesture.rebase();
  regional.reset();
  frame = undefined;
  minimapFrame = undefined;
  original = undefined;
  focusResolver.setCountries([]);
  quadtree = [];
  requests = 0;
  atlasBytes = 0;
  latest = undefined;
  continent = undefined;
  setStatus("Loading geometry…", "loading");
  
  schedule();
  try {
    const resolution = selectedFile ? "custom" : sourceName === "auto" ? "110m" : sourceName;
    const session = makeAtlas(resolution);
    initialSession = session;
    await session.initialized;
    if (id !== epoch || disposed) { session.dispose(); return; }
    initialSession = undefined;
    activate(session);
  } catch (e) {
    if (id === epoch && !disposed && e.name !== "AbortError") error(e);
  }
}
$("mode").addEventListener("change", () => {
  if ($("mode").value === "original") {
    setStatus(
      original ? "Original geometry" : "Loading geometry…",
      original ? "ready" : "loading",
    );
  } else {
    if (frame)
      setStatus(
        (frame.level === latest?.target ? "Ready" : "Refining geometry…") +
          " · LOD " +
          frame.level +
          " · " +
          frame.vertices +
          " / " +
          frame.sourceVertices +
          " vertices" +
          (frame.fallbackGroups || frame.invalidGroups
            ? " · source fallback/invalid coarse geometry"
            : ""),
        frame.level === latest?.target ? "ready" : "loading",
      );  }
  requestLevel();
  schedule();
});
$("level").addEventListener("input", () => {
  $("level-value").value = $("level").value;
  $("level-value").textContent = $("level").value;
  requestLevel();
  schedule();
});
function applyNav() {
  nav.smooth = $("smooth").checked;
  for (const [key, id] of NAV_SLIDERS) {
    nav[key] = Number($(id).value);
    $(id + "-value").textContent = $(id).value;
  }
  camera.setParams({ responseMs: nav.response, damping: nav.damping });
  applyTuning();
  if (!nav.smooth && moving && !camera.thrusting) {
    camera.snap();
    moving = false;
    syncState();
  }
  schedule();
}
$("smooth").checked = nav.smooth;
for (const [key, id] of NAV_SLIDERS) {
  $(id).value = nav[key];
  $(id + "-value").textContent = String(nav[key]);
  $(id).addEventListener("input", applyNav);
}
$("smooth").addEventListener("change", applyNav);
$("show-quadtree").addEventListener("change", schedule);
$("reset").addEventListener("click", reset);
$("retry").addEventListener("click", () => void init());
$("atlas").addEventListener("change", () => {
  selectedFile = null;
  $("file").value = "";
  sourceName = $("atlas").value;
  void init();
});
$("file").addEventListener("change", () => {
  selectedFile = $("file").files[0] ?? null;
  void init();
});
{
  const params = new URLSearchParams(location.search),
    requested = params.get("fixture") === "1" ? "fixture" : params.get("atlas");
  if ([...$("atlas").options].some((o) => o.value === requested)) {
    $("atlas").value = requested;
    sourceName = requested;
  }
}
window.addEventListener(
  "pagehide",
  (e) => {
    if (e.persisted) return;
    disposed = true;
    draw.cancelQuadtree();
    epoch++;
    upgrade.reset(false);
    initialSession?.dispose();
    activeSession?.dispose();
    initialSession = activeSession = undefined;
    frame = minimapFrame = original = continent = latest = undefined;
    regional.reset();
    geometryCache.dispose();
    detach();
    detachKeyboard();
    observer.disconnect();
    if (raf) cancelAnimationFrame(raf);
  },
  { once: true },
);
void init();
