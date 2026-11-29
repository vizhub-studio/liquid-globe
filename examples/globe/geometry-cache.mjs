// Per-globe memory cache. Byte estimates are not JS heap measurements.
export const MiB = 1024 * 1024;

export function createWeightedCache(maxBytes, maxEntries = Infinity) {
  const entries = new Map();
  let bytes = 0;
  let evictions = 0;
  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key, value, weight) {
      this.delete(key);
      if (weight > maxBytes || maxEntries === 0) return;
      entries.set(key, { value, weight });
      bytes += weight;
      while (bytes > maxBytes || entries.size > maxEntries) {
        this.delete(entries.keys().next().value);
        evictions++;
      }
    },
    delete(key) {
      const entry = entries.get(key);
      if (entry) {
        bytes -= entry.weight;
        entries.delete(key);
      }
    },
    clear() {
      entries.clear();
      bytes = 0;
    },
    stats: () => ({ entries: entries.size, bytes, evictions }),
  };
}

// Coordinate storage estimate, including array overhead.
export function estimateGeometryBytes(geometry) {
  let bytes = 128;
  const visit = (value) => {
    if (Array.isArray(value)) {
      bytes += 32 + value.length * 8;
      for (const child of value) if (Array.isArray(child)) visit(child);
    }
  };
  visit(geometry?.coordinates);
  return bytes;
}

export function createGeometryCache({
  fetcher = globalThis.fetch,
  baseUrl = globalThis.location?.href,
  maxBytes = 1024 * MiB,
} = {}) {
  const ready = createWeightedCache(maxBytes);
  const pending = new Map();
  const lifetime = new AbortController();
  let hits = 0,
    joined = 0,
    downloads = 0,
    failures = 0;
  const counts = new Map();
  // Download progress listeners per in-flight URL. Callers that join an
  // in-flight request listen too and get the most recent value immediately.
  const listeners = new Map(),
    lastProgress = new Map();
  function listen(key, onProgress) {
    if (!onProgress) return;
    let set = listeners.get(key);
    if (!set) listeners.set(key, (set = new Set()));
    set.add(onProgress);
    const last = lastProgress.get(key);
    if (last) onProgress(last);
  }
  function emit(key, loaded, total) {
    // Content-Length is the encoded size but the stream yields decoded bytes,
    // so a compressed response can overshoot it. Once it does, the total is
    // meaningless and progress becomes indeterminate (bytes only).
    const progress = total > 0 && loaded <= total ? { loaded, total } : { loaded };
    lastProgress.set(key, progress);
    for (const fn of listeners.get(key) ?? []) fn(progress);
  }
  async function readText(response, key) {
    const reader = listeners.has(key) ? response.body?.getReader?.() : undefined;
    if (!reader) return response.text();
    const total = Number(response.headers?.get?.("content-length")),
      decoder = new TextDecoder();
    let loaded = 0,
      text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      loaded += value.byteLength;
      text += decoder.decode(value, { stream: true });
      emit(key, loaded, total);
    }
    return text + decoder.decode();
  }
  function load(url, onProgress) {
    const key = new URL(url, baseUrl).href;
    if (lifetime.signal.aborted)
      return Promise.reject(new DOMException("Disposed", "AbortError"));
    const cached = ready.get(key);
    if (cached) {
      hits++;
      return Promise.resolve(cached);
    }
    if (pending.has(key)) {
      joined++;
      listen(key, onProgress);
      return pending.get(key);
    }
    downloads++;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    listen(key, onProgress);
    const promise = Promise.resolve()
      .then(() => fetcher(key, { signal: lifetime.signal }))
      .then(async (response) => {
        if (!response.ok)
          throw new Error("Geometry HTTP " + response.status + ": " + key);
        const text = await readText(response, key);
        const bytes = new TextEncoder().encode(text).length;
        const value = { data: JSON.parse(text), bytes };
        if (!lifetime.signal.aborted) ready.set(key, value, bytes * 4 + 128);
        return value;
      })
      .catch((error) => {
        failures++;
        throw error;
      })
      .finally(() => {
        pending.delete(key);
        listeners.delete(key);
        lastProgress.delete(key);
      });
    pending.set(key, promise);
    return promise;
  }
  return {
    load,
    cached: (url) => ready.get(new URL(url, baseUrl).href),
    canRetain: (bytes) => bytes * 4 + 128 <= maxBytes,
    fetch: async (url) => {
      const { data } = await load(url);
      return { ok: true, json: async () => data };
    },
    stats: () => ({
      ...ready.stats(),
      hits,
      joined,
      downloads,
      failures,
      pending: pending.size,
      byUrl: Object.fromEntries(counts),
    }),
    dispose() {
      lifetime.abort();
      pending.clear();
      ready.clear();
    },
  };
}

export function createRegionalFrameCache() {
  const cache = createWeightedCache(16 * MiB, 8);
  return {
    get: (level) => cache.get(level),
    set: (level, frame) =>
      cache.set(level, frame, estimateGeometryBytes(frame.geometry)),
    clear: () => cache.clear(),
  };
}
