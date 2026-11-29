import { createGeometryCache } from "./geometry-cache.mjs";

// One source cache per globe, shared by all regional workers.
let cache;
self.onmessage = async ({ data }) => {
  const { id, url, port, baseUrl, metadataOnly, cacheOnly } = data;
  cache ??= createGeometryCache({ baseUrl });
  const target = port ?? self;
  try {
    const pending = cacheOnly
      ? Promise.resolve(cache.cached(url))
      : cache.load(url);
    self.postMessage({ stats: cache.stats() });
    const result = await pending;
    if (!result) throw new Error("REGIONAL_SOURCE_CACHE_MISS");
    target.postMessage({
      id,
      result: metadataOnly
        ? {
            bytes: result.bytes,
            cached: Boolean(cache.cached(url)),
            cacheable: cache.canRetain(result.bytes),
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
