// Regional topology goes directly from the source worker to the regional worker.
export function createSourceClient(
  worker,
  baseUrl = globalThis.location?.href,
) {
  const pending = new Map(),
    regional = new Map();
  let id = 0,
    closed = false;
  let stats = {
    entries: 0,
    bytes: 0,
    evictions: 0,
    hits: 0,
    joined: 0,
    downloads: 0,
    failures: 0,
    pending: 0,
    byUrl: {},
  };
  function fail(error) {
    if (closed) return;
    closed = true;
    worker.terminate();
    for (const request of pending.values()) request.reject(error);
    for (const onError of regional.values()) onError(error);
    pending.clear();
    regional.clear();
  }
  worker.onmessage = ({ data }) => {
    // Download progress for a pending load/prefetch: { loaded, total? } bytes.
    if (data.type === "progress") {
      pending.get(data.id)?.onProgress?.(data.progress);
      return;
    }
    if (data.stats) stats = data.stats;
    if (data.done !== undefined) regional.delete(data.done);
    const request = pending.get(data.id);
    if (!request) return;
    pending.delete(data.id);
    if (data.error) request.reject(new Error(data.error));
    else request.resolve(data.result);
  };
  worker.onerror = (event) =>
    fail(new Error(event.message || "Source worker failed"));
  worker.onmessageerror = () => fail(new Error("Source worker message failed"));
  function load(url, metadataOnly = false, onProgress) {
    if (closed) return Promise.reject(new Error("Source worker closed"));
    const requestId = ++id;
    return new Promise((resolve, reject) => {
      pending.set(requestId, { resolve, reject, onProgress });
      try {
        worker.postMessage({ id: requestId, url, baseUrl, metadataOnly });
      } catch (error) {
        pending.delete(requestId);
        reject(error);
      }
    });
  }
  return {
    load,
    prefetch: (url, onProgress) => load(url, true, onProgress),
    fetch: async (url) => {
      const { data } = await load(url);
      return { ok: true, json: async () => data };
    },
    connect(url, onError, cacheOnly = false) {
      if (closed) throw new Error("Source worker closed");
      const requestId = ++id;
      const { port1, port2 } = new MessageChannel();
      regional.set(requestId, onError);
      try {
        worker.postMessage(
          { id: requestId, url, baseUrl, port: port1, cacheOnly },
          [port1],
        );
      } catch (error) {
        regional.delete(requestId);
        port1.close();
        port2.close();
        throw error;
      }
      return port2;
    },
    stats: () => stats,
    dispose: () => fail(new DOMException("Disposed", "AbortError")),
  };
}
export function receiveSource(port) {
  return new Promise((resolve, reject) => {
    port.onmessage = ({ data }) => {
      port.close();
      if (data.error) reject(new Error(data.error));
      else resolve(data.result.data);
    };
    port.onmessageerror = () => {
      port.close();
      reject(new Error("Unable to deserialize regional source"));
    };
  });
}
