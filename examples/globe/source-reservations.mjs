import { MiB } from "./geometry-cache.mjs";

// Oversized regional sources cannot fit the long-lived LRU byte budget, but the
// immediate cache-only handoff from `prefetch` to `connect` must still succeed.
// This bounded store keeps the most recently parsed oversized topologies only
// until they are handed to the regional worker, so such a layer is downloaded
// and parsed exactly once.
export function createSourceReservations(maxBytes = 384 * MiB) {
  const entries = new Map();
  let bytes = 0,
    evictions = 0;
  return {
    has: (key) => entries.has(key),
    reserve(key, value) {
      if (entries.has(key) || value.bytes > maxBytes) return;
      while (bytes + value.bytes > maxBytes && entries.size) {
        const oldest = entries.keys().next().value;
        bytes -= entries.get(oldest).bytes;
        entries.delete(oldest);
        evictions++;
      }
      entries.set(key, value);
      bytes += value.bytes;
    },
    take(key) {
      const value = entries.get(key);
      if (!value) return undefined;
      bytes -= value.bytes;
      entries.delete(key);
      return value;
    },
    stats: () => ({ entries: entries.size, bytes, evictions }),
  };
}
