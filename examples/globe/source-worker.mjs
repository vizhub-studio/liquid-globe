import { createGeometryCache } from "./geometry-cache.mjs";
import { createSourceReservations } from "./source-reservations.mjs";

const reservations = createSourceReservations();
let cache;

self.onmessage = async ({ data }) => {
  const { id, url, port, baseUrl, metadataOnly, cacheOnly } = data;
  cache ??= createGeometryCache({ baseUrl });
  const target = port ?? self;
  const key = new URL(url, baseUrl).href;
  try {
    let result;
    if (cacheOnly) {
      result = cache.cached(key) ?? reservations.take(key);
    } else {
      result = await cache.load(key);
      if (result && !cache.canRetain(result.bytes))
        reservations.reserve(key, result);
    }
    self.postMessage({ stats: cache.stats() });
    if (!result) throw new Error("REGIONAL_SOURCE_CACHE_MISS");
    target.postMessage({
      id,
      result: metadataOnly
        ? {
            bytes: result.bytes,
            cached: Boolean(cache.cached(key)),
            cacheable: cache.canRetain(result.bytes),
            reserved: reservations.has(key),
          }
        : result,
    });
  } catch (error) {
    target.postMessage({ id, error: String(error.message ?? error) });
  } finally {
    port?.close();
    self.postMessage({ done: id, stats: cache.stats() });
  }
};
