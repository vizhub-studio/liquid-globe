// Each session owns its own workers, schedulers, topology metadata and frames.
import { createGeographyLayer } from "./continents.mjs";
import { MIN_AUTO_LEVEL, createLatestGeometry } from "./lod.mjs";

const cancelled = () => new DOMException("Atlas session disposed", "AbortError");
const drawable = (geometry) => geometry?.type === "FeatureCollection" &&
  geometry.features.length > 0;

export function createAtlasSession({
  resolution, createClient, connectAtlas, loadCustom, d3,
  prewarm = true, onProgress = () => {}, onChange = () => {},
  onRequest = () => {}, onError = () => {},
}) {
  const client = createClient();
  let disposed = false, countryFrame = false;
  const session = {
    resolution, client, ready: false,
    dispose() {
      if (disposed) return;
      disposed = true;
      session.latest?.dispose();
      session.geography?.dispose();
      client.dispose();
    },
    select(view, previousTier) {
      if (!session.ready || disposed) return;
      session.geography?.select(view.raw, view.pinned, previousTier);
      if ((session.geography?.tier ?? "country") === "country" && !view.original &&
          session.latest.target !== view.level)
        void session.latest.select(view.level);
    },
    promotionError() {
      const geo = session.geography;
      if (!geo || geo.requestedTier === geo.tier) return null;
      return geo.requestedTier === "land" ? geo.landError : geo.continentError;
    },
    canPromote(view) {
      if (!session.ready || disposed) return false;
      const geo = session.geography;
      const tier = geo?.requestedTier ?? "country";
      if (tier !== "country") {
        if (geo.renderedTier(view.original) !== tier) return false;
        return drawable(view.original ? geo.originalFor(tier) : geo.frameFor(tier)?.geojson);
      }
      return drawable(view.original ? session.original : session.frame?.geojson) &&
        (view.original || countryFrame || session.frame.level === view.level);
    },
  };
  const check = () => { if (disposed) throw cancelled(); };
  const changed = () => { if (!disposed) onChange(session); };
  const failed = (error) => { if (!disposed) onError(session, error); };
  session.initialized = Promise.resolve().then(async () => {
    check();
    let result;
    if (connectAtlas) {
      const port = connectAtlas((error) => client.dispose(error));
      result = await client.initAtlas(port, resolution, onProgress);
    } else {
      const { source, bytes } = await loadCustom();
      check();
      session.bytes = bytes;
      result = await client.init(source, onProgress);
    }
    check();
    session.original = result.original;
    session.bytes = result.bytes ?? session.bytes ?? 0;
    session.adjacency = result.adjacency ?? [];
    session.quadtree = result.quadtree ?? [];
    if (result.prepared) {
      session.geography = createGeographyLayer({
        resolution, d3, prepared: result.prepared, prewarm, createClient,
        createScheduler: createLatestGeometry, onRequest, onChange: changed,
      });
    }
    session.latest = createLatestGeometry({
      request: (level) => { onRequest(); return client.query(level); },
      onFrame: (frame) => {
        if (disposed) return;
        countryFrame = true;
        session.frame = frame;
        changed();
      },
      onError: failed,
    });
    onProgress({ stage: "Reconstructing initial geometry" });
    session.minimapFrame = session.frame = await client.query(MIN_AUTO_LEVEL);
    check();
    if (!drawable(session.frame.geojson)) throw new Error("Empty initial atlas frame");
    session.ready = true;
    return session;
  }).catch((error) => {
    session.dispose();
    throw error;
  });
  return session;
}

// The first interactive draw, not the source response, authorizes upgrade.
export function createAtlasUpgrade({ queue, cancel, start, changed = () => {} }) {
  let generation = 0, pending = null, candidate, phase = "fixed", error = "";
  let firstMs, fullMs, startedAt = 0;
  const now = () => performance.now();
  function reset(auto) {
    generation++;
    if (pending !== null) cancel(pending);
    pending = null;
    candidate?.dispose();
    candidate = undefined;
    phase = auto ? "initial" : "fixed";
    error = "";
    firstMs = fullMs = undefined;
    startedAt = now();
  }
  function fail(reason) {
    candidate?.dispose();
    candidate = undefined;
    phase = "failed";
    error = String(reason?.message ?? reason);
    changed();
  }
  function painted() {
    if (firstMs === undefined) firstMs = now() - startedAt;
    if (phase === "fixed" || phase === "promoted") fullMs ??= now() - startedAt;
    if (phase !== "initial") return;
    phase = "queued";
    const id = generation;
    pending = queue(() => {
      if (generation !== id) return;
      pending = null;
      phase = "preparing";
      try {
        const next = start();
        candidate = next;
        next.initialized.then(() => {
          if (candidate === next && generation === id) changed();
        }, (reason) => {
          if (candidate === next && generation === id) fail(reason);
        });
      } catch (reason) { fail(reason); }
      changed();
    });
  }
  function promote(view, previousTier) {
    if (!candidate?.ready) return;
    const selected = candidate;
    selected.select(view, previousTier);
    if (candidate !== selected) return;
    const problem = selected.promotionError();
    if (problem) { fail(problem); return; }
    if (!candidate.canPromote(view)) return;
    const next = candidate;
    candidate = undefined;
    phase = "promoted";
    return next;
  }
  return {
    reset, painted, promote,
    candidateFailed(session, reason) {
      if (session === candidate) fail(reason);
    },
    get candidate() { return candidate; },
    get phase() { return phase; },
    get error() { return error; },
    get firstMs() { return firstMs; },
    get fullMs() { return fullMs; },
  };
}
