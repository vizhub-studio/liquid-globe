import { createGeometryCache } from "./geometry-cache.mjs";

// One source cache per globe, shared by all regional workers.
let cache;
self.onmessage = async ({ data }) => {
  const { id, url, port, baseUrl } = data;
  cache ??= createGeometryCache({ baseUrl });
  const target = port ?? self;
  try {
    const pending = cache.load(url);
    self.postMessage({ stats: cache.stats() });
    const result = await pending;
    target.postMessage({ id, result });
  } catch (error) {
    target.postMessage({ id, error: String(error.message ?? error) });
  } finally {
    port?.close();
    self.postMessage({ done: id, stats: cache.stats() });
  }
};
