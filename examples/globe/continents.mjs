import { naturalEarthContinents } from "./natural-earth-continents.mjs";

export const COUNTRY_THRESHOLD = 4.2;
export const CONTINENT_ENTER = 4.1;
export const CONTINENT_MIN_LEVEL = 0;
export const LAND_THRESHOLD = 2;
export const LAND_ENTER = 1.9;
export const LAND_MIN_ZOOM = 0.0625;
export const CONTINENT_MIN_ZOOM = 0.25;
export const CONTINENTS = [
  "Africa", "Antarctica", "Asia", "Europe", "North America",
  "Oceania", "South America",
];

const normalize = (s) => String(s ?? "").normalize("NFKD")
  .replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const aliases = {
  XKX: "Europe", XKS: "Europe", XNC: "Asia", XSL: "Africa",
  XWS: "Africa", SML: "Africa", SDS: "Africa", PSX: "Asia",
  SAH: "Africa", KOS: "Europe", CYN: "Asia", SOL: "Africa",
};
const nameAliases = {
  kosovo: "Europe", northerncyprus: "Asia", ncyprus: "Asia",
  somaliland: "Africa", westernsahara: "Africa", wsahara: "Africa",
  gaza: "Asia", gazastrip: "Asia", kurilislands: "Asia",
  southsudan: "Africa", frenchsouthernandantarcticlands: "Antarctica",
  frsantarcticlands: "Antarctica",
};

export function continentForCountry(geometry, resolution) {
  const m = naturalEarthContinents[resolution];
  if (!m) return undefined;
  const p = geometry.properties ?? {};
  const code = String(p.a3 ?? p.ISO_A3 ?? p.ADM0_A3 ?? "").toUpperCase();
  const id = String(geometry.id ?? "");
  const name = normalize(p.name ?? p.NAME ?? p.admin ?? p.ADMIN);
  const lookup = (map, key) => Object.hasOwn(map, key) ? map[key] : undefined;
  return lookup(m.codes, code) ?? lookup(aliases, code) ??
    (/^\d+$/.test(id) ? lookup(m.numeric, String(Number(id))) : undefined) ??
    lookup(m.names, name) ?? lookup(nameAliases, name);
}

// The raw camera LOD, not the quantized/clamped country query, selects the tier.
export function geographyTier(raw, previous, pinned = false) {
  if (!Number.isFinite(raw)) throw new Error("Invalid geography LOD");
  if (pinned || previous == null)
    return raw < LAND_THRESHOLD ? "land" :
      raw < COUNTRY_THRESHOLD ? "continent" : "country";
  if (raw < LAND_ENTER || (previous === "land" && raw < LAND_THRESHOLD))
    return "land";
  if (previous === "country" && raw >= CONTINENT_ENTER) return "country";
  return raw >= COUNTRY_THRESHOLD ? "country" : "continent";
}

export function landLevel(raw) {
  if (!Number.isFinite(raw)) throw new Error("Invalid land LOD");
  return Math.round(Math.max(0, Math.min(LAND_THRESHOLD, raw)) * 10) / 10;
}

export function continentLevel(raw) {
  if (!Number.isFinite(raw)) throw new Error("Invalid continent LOD");
  return Math.round(Math.max(CONTINENT_MIN_LEVEL,
    Math.min(COUNTRY_THRESHOLD, raw)) * 10) / 10;
}

// TopoJSON can pad a quantized, collapsed ring with repeated coordinates.
// A collapsed exterior must discard its polygon, not promote a hole.
function hasValidRing(ring) {
  return ring.length >= 4 &&
    String(ring[0]) === String(ring.at(-1)) &&
    new Set(ring.slice(0, -1).map(String)).size >= 3;
}

function cleanDissolvedGeometry(geometry) {
  return {
    ...geometry,
    coordinates: geometry.coordinates
      .filter((polygon) => polygon.length && hasValidRing(polygon[0]))
      .map(([shell, ...holes]) => [shell, ...holes.filter(hasValidRing)]),
  };
}

export function dissolveLand(source, topojson, d3) {
  const countries = source?.objects?.countries;
  if (source?.type !== "Topology" || countries?.type !== "GeometryCollection" ||
      !countries.geometries.length)
    throw new Error("Land rollup requires country TopoJSON");
  const geometry = cleanDissolvedGeometry(topojson.merge(source, countries.geometries));
  if (geometry.type !== "MultiPolygon" || !geometry.coordinates.length)
    throw new Error("Empty dissolved land");
  if (d3) {
    const area = d3.geoArea(geometry);
    if (!Number.isFinite(area) || area <= 0 || area >= 2 * Math.PI ||
        geometry.coordinates.some(coordinates => {
          const a = d3.geoArea({ type: "Polygon", coordinates });
          return !Number.isFinite(a) || a <= 0 || a >= 2 * Math.PI;
        }))
      throw new Error("Dissolved land failed spherical area check");
  }
  return { type: "FeatureCollection", features: [
    { type: "Feature", id: "land", properties: { name: "Land" }, geometry },
  ] };
}

export function dissolveContinents(source, resolution, topojson, d3, getLand) {
  const countries = source?.objects?.countries;
  if (source?.type !== "Topology" || countries?.type !== "GeometryCollection" ||
      !countries.geometries.length)
    throw new Error("Continent rollup requires country TopoJSON");
  const groups = new Map();
  const unmapped = [];
  for (const geometry of countries.geometries) {
    const continent = continentForCountry(geometry, resolution);
    if (!continent) {
      unmapped.push(String(geometry.id ?? "?") + ":" + (geometry.properties?.name ?? "?"));
      continue;
    }
    if (!groups.has(continent)) groups.set(continent, []);
    groups.get(continent).push(geometry);
  }
  if (unmapped.length) throw new Error("Unmapped atlas countries: " + unmapped.join(", "));
  const features = CONTINENTS.filter((id) => groups.has(id)).map((id) => {
    const geometry = cleanDissolvedGeometry(topojson.merge(source, groups.get(id)));
    if (geometry.type !== "MultiPolygon" || !geometry.coordinates.length)
      throw new Error("Empty dissolved continent: " + id);
    return { type: "Feature", id, properties: { name: id }, geometry };
  });
  const result = { type: "FeatureCollection", features };
  // D3 spherical area detects reversed complements and major land loss.
  // Compare with the same topology's all-country union rather than a sum
  // that can double-count overlapping/disputed source features.
  if (d3) {
    const land = getLand ? getLand() : dissolveLand(source, topojson, d3);
    const expected = d3.geoArea(land);
    const actual = d3.geoArea(result);
    if (!Number.isFinite(actual) || expected <= 0 ||
        Math.abs(actual - expected) > Math.max(1e-8, expected * 0.005))
      throw new Error("Dissolved continents failed spherical land-area check");
  }
  return result;
}

function vertexCount(g) {
  const count = (coordinates) => typeof coordinates[0] === "number" ? 1 :
    coordinates.reduce((n, child) => n + count(child), 0);
  return g.features.reduce((n, f) => n + count(f.geometry.coordinates), 0);
}

// The test and runtime share the exact acceptance policy. Never publish
// empty continents, invalid rings, or major spherical area loss.
export function selectContinentFrame(original, f, d3) {
  const missingLand = !f.geojson || original.features.some((source) => {
    const candidate = f.geojson?.features.find((g) => g.id === source.id);
    const geometry = candidate?.geometry;
    const polygons = geometry?.type === "Polygon" ? [geometry.coordinates] :
      geometry?.type === "MultiPolygon" ? geometry.coordinates : [];
    if (!polygons.length || polygons.some((p) => !p.length || !p.every(hasValidRing)))
      return true;
    if (!d3) return false;
    const area = d3.geoArea(candidate), expected = d3.geoArea(source);
    return !Number.isFinite(area) || area <= expected * 0.5 || area >= expected * 1.5;
  });
  return f.invalidGroups || missingLand
    ? { ...f, geojson: original, vertices: vertexCount(original),
        sourceVertices: vertexCount(original), continentSourceFallback: true }
    : f;
}

// Check each major disconnected component as well as total area. Tiny islands
// may legitimately collapse according to the engine's tree-native policy.
const majorComponents = new WeakMap();
function majorLandComponents(original, d3) {
  if (majorComponents.has(original)) return majorComponents.get(original);
  const total = d3.geoArea(original);
  const major = original.features[0].geometry.coordinates
    .map(coordinates => ({ type: "Polygon", coordinates }))
    .map(polygon => ({ polygon, area: d3.geoArea(polygon) }))
    .filter(({ area }) => area >= total * 0.01)
    .map(({ polygon, area }) => {
      const points = [];
      const center = d3.geoCentroid(polygon);
      if (d3.geoContains(polygon, center)) points.push(center);
      // A centroid may lie outside a concave mainland or over water.
      for (let lat = -85; lat <= 85; lat += 10)
        for (let lon = -175; lon <= 175; lon += 10)
          if (d3.geoContains(polygon, [lon, lat])) points.push([lon, lat]);
      return { area, points };
    });
  majorComponents.set(original, major);
  return major;
}

export function selectLandFrame(original, f, d3) {
  const checked = selectContinentFrame(original, f, d3);
  let invalid = !!checked.continentSourceFallback;
  if (!invalid && d3) {
    const g = checked.geojson.features[0].geometry;
    const polygons = (g.type === "Polygon" ? [g.coordinates] : g.coordinates)
      .map(coordinates => ({ type: "Polygon", coordinates }))
      .map(polygon => ({ polygon, area: d3.geoArea(polygon) }));
    const used = new Set();
    for (const major of majorLandComponents(original, d3)) {
      const match = polygons.findIndex(({ polygon, area }, i) =>
        !used.has(i) && area >= major.area * 0.5 && area <= major.area * 1.5 &&
        (!major.points.length || major.points.some(p => d3.geoContains(polygon, p))));
      if (match < 0) { invalid = true; break; }
      used.add(match);
    }
  }
  return invalid ? { ...f, geojson: original, vertices: vertexCount(original),
    sourceVertices: vertexCount(original), landSourceFallback: true } : f;
}

// Independent tier, worker and bounded LOD cache. Publication is gated by the
// caller's current tier, so a late continent response cannot replace countries.
// No worker is created for unsupported/custom sources.
export function createContinentLayer({ source, resolution, topojson, d3,
  createClient, createScheduler, onChange = () => {}, onRequest = () => {},
  getLand, kind = "continent", prepared, prewarm = true }) {
  const isLand = kind === "land";
  const levelFor = isLand ? landLevel : continentLevel;
  let original, frame, client, scheduler, error, desired, tier, disposed = false;
  let initialized = false, started = false;
  const fail = (e) => {
    if (disposed) return;
    error = String(e?.message ?? e);
    tier = "country";
    if (isLand && original) {
      frame = { geojson: original, level: desired, vertices: vertexCount(original),
        sourceVertices: vertexCount(original), landSourceFallback: true };
    }
    scheduler?.dispose();
    client?.dispose();
    onChange();
  };
  const publish = (f) => {
    if (disposed) return;
    frame = f.rollupValidated ? f :
      isLand ? selectLandFrame(original, f, d3) : selectContinentFrame(original, f, d3);
    onChange();
  };
  const query = (level) => {
    if (scheduler && scheduler.target !== level) void scheduler.select(level);
  };
  const select = (raw, pinned = false) => {
    // This controller can still be used independently for the continent tier.
    // The outer geography controller selects semantic tiers.
    const next = geographyTier(raw, tier, pinned);
    tier = error ? "country" : isLand
      ? (next === "land" ? "land" : "country")
      : (next === "country" ? "country" : "continent");
    desired = levelFor(raw);
    if (isLand && error && original && frame) frame = { ...frame, level: desired };
    if (tier === kind) {
      ensureStarted();
      query(desired);
    }
    return tier;
  };
  const dispose = () => {
    disposed = true;
    scheduler?.dispose();
    client?.dispose();
  };
  const start = async () => {
    try {
      if (isLand) original = getLand ? getLand() : dissolveLand(source, topojson, d3);
      else if (prepared) {
        if (prepared.continentError) throw new Error(prepared.continentError);
        original = prepared.continent;
      } else original = dissolveContinents(source, resolution, topojson, d3, getLand);
      if (isLand) onChange(); // show the valid union while the worker builds
      client = createClient();
      const res = await client.init(original, undefined, kind);
      if (disposed) return;
      original = res.original ?? original;
      initialized = true;
      scheduler = createScheduler({
        cacheCapacity: 3,
        request: (level) => { onRequest(); return client.query(level); },
        onFrame: publish,
        onError: fail,
      });
      // Prewarm even when the camera begins at country detail.
      query(tier === kind ? desired : isLand ? LAND_ENTER : CONTINENT_ENTER);
      onChange();
    } catch (e) { fail(e); }
  };
  // Defer start so the caller can store the layer before callbacks fire.
  function ensureStarted() {
    if (started || disposed) return;
    started = true;
    void Promise.resolve().then(() => { if (!disposed) return start(); });
  }
  if (prewarm) ensureStarted();
  return {
    select, dispose, prewarm: ensureStarted,
    get tier() { return tier ?? "country"; },
    get target() { return desired; },
    get original() { return original; },
    get frame() { return frame; },
    get error() { return error; },
    get initialized() { return initialized; },
  };
}

// The continent worker prewarms as before. Land is built lazily near its
// transition (at most one additional worker and three cached levels).
// Both controllers share the all-country union, not simplified GeoJSON.
export function createGeographyLayer(options) {
  let union, unionError, land, raw, wanted, disposed = false;
  let sourceFrame, prewarmEnabled = options.prewarm !== false;
  const getLand = () => {
    if (options.prepared) {
      if (options.prepared.landError) throw new Error(options.prepared.landError);
      return options.prepared.land;
    }
    if (unionError) throw unionError;
    if (!union) {
      try { union = dissolveLand(options.source, options.topojson, options.d3); }
      catch (e) { unionError = e; throw e; }
    }
    return union;
  };
  const continent = createContinentLayer({ ...options, getLand });
  const select = (level, pinned = false, previous = wanted) => {
    raw = level;
    wanted = geographyTier(raw, previous, pinned);
    if (!land && (wanted === "land" || (prewarmEnabled && !pinned && raw < 2.5))) {
      land = createContinentLayer({ ...options, getLand, kind: "land", prewarm: prewarmEnabled });
    }
    // Do not enqueue new queries for inactive layers. In-flight work remains
    // bounded and may populate its own cache, but can never select the tier.
    if (wanted === "land" && land) {
      land.select(Math.min(raw, LAND_THRESHOLD - 0.001), true);
      if (land.error && !land.original) continent.select(raw, true);
    } else if (wanted === "continent") continent.select(raw, true);
    return tier();
  };
  const tier = () => {
    if (wanted === "land" && !(land?.error && !land.original)) return "land";
    if (wanted !== undefined && wanted !== "country" && !continent.error) return "continent";
    return "country";
  };
  const layerFor = id => id === "land" ? land : id === "continent" ? continent : undefined;
  const renderedTier = (originalMode = false) => {
    const active = tier(), layer = layerFor(active);
    if (active === "country") return active;
    if (originalMode ? layer?.original : layer?.frame?.geojson ||
        (active === "land" && layer?.original)) return active;
    if (active === "land" && (originalMode ? continent.original : continent.frame?.geojson))
      return "continent";
    return "country";
  };
  return {
    select, renderedTier,
    activate() {
      if (disposed) return;
      prewarmEnabled = true;
      continent.prewarm();
    },
    dispose() { if (disposed) return; disposed = true; continent.dispose(); land?.dispose(); },
    get tier() { return tier(); },
    get requestedTier() { return wanted ?? "country"; },
    get target() { return tier() === "land" ? landLevel(raw) : continentLevel(raw ?? COUNTRY_THRESHOLD); },
    get continentError() { return continent.error; },
    get landError() { return land?.error ?? (unionError && String(unionError.message ?? unionError)); },
    get error() { return tier() === "country" && wanted !== "country" ? continent.error || land?.error : undefined; },
    get continentSourceFallback() { return !!continent.frame?.continentSourceFallback; },
    get landSourceFallback() { return !!land?.frame?.landSourceFallback; },
    originalFor(id) { return layerFor(id)?.original; },
    frameFor(id) {
      const layer = layerFor(id);
      if (layer?.frame) return layer.frame;
      if (id === "land" && layer?.original) {
        if (sourceFrame?.geojson !== layer.original) {
          const vertices = vertexCount(layer.original);
          sourceFrame = { geojson: layer.original, vertices, sourceVertices: vertices };
        }
        return sourceFrame;
      }
    },
  };
}
