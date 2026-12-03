import { naturalEarthContinents } from "./natural-earth-continents.mjs";

export const COUNTRY_THRESHOLD = 4.2;
export const CONTINENT_ENTER = 4.1;
export const CONTINENT_MIN_LEVEL = 0;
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
    return raw < COUNTRY_THRESHOLD ? "continent" : "country";
  if (previous === "continent")
    return raw >= COUNTRY_THRESHOLD ? "country" : "continent";
  return raw < CONTINENT_ENTER ? "continent" : "country";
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

export function dissolveContinents(source, resolution, topojson, d3) {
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
    const land = cleanDissolvedGeometry(topojson.merge(source, countries.geometries));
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

// Independent tier, worker and bounded LOD cache. Publication is gated by the
// caller's current tier, so a late continent response cannot replace countries.
// No worker is created for unsupported/custom sources.
export function createContinentLayer({ source, resolution, topojson, d3,
  createClient, createScheduler, onChange = () => {}, onRequest = () => {} }) {
  let original, frame, client, scheduler, error, desired, tier, disposed = false;
  let initialized = false;
  const fail = (e) => {
    if (disposed) return;
    error = String(e?.message ?? e);
    tier = "country";
    scheduler?.dispose();
    client?.dispose();
    onChange();
  };
  const publish = (f) => {
    if (disposed) return;
    frame = selectContinentFrame(original, f, d3);
    onChange();
  };
  const query = (level) => {
    if (scheduler && scheduler.target !== level) void scheduler.select(level);
  };
  const select = (raw, pinned = false) => {
    tier = error ? "country" : geographyTier(raw, tier, pinned);
    desired = continentLevel(raw);
    if (tier === "continent") query(desired);
    return tier;
  };
  const dispose = () => {
    disposed = true;
    scheduler?.dispose();
    client?.dispose();
  };
  const start = async () => {
    try {
      original = dissolveContinents(source, resolution, topojson, d3);
      client = createClient();
      const res = await client.init(original);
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
      query(tier === "continent" ? desired : CONTINENT_ENTER);
      onChange();
    } catch (e) { fail(e); }
  };
  // Defer start so the caller can store the layer before callbacks fire.
  void Promise.resolve().then(() => { if (!disposed) return start(); });
  return {
    select, dispose,
    get tier() { return tier ?? "country"; },
    get target() { return desired; },
    get original() { return original; },
    get frame() { return frame; },
    get error() { return error; },
    get initialized() { return initialized; },
  };
}
