// Loading pulse for polygons whose subdivisions are still loading.
export const PULSE_PERIOD_MS = 500;
// Each polygon's half-period is the base +/- this fraction, fixed per key.
export const PULSE_JITTER = 0.15;
const PULSE_ALPHA = 0.03;
const REDUCED_MOTION_ALPHA = 0.045;

// FNV-1a followed by a murmur3 finaliser, so similar keys ("USA:06", "USA:36")
// still spread across the whole range.
function hash32(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

// Deterministic pseudo-random timing for a polygon key: stable for the whole
// load and across reloads (no per-frame randomness, so no extra flicker).
export function pulseTiming(
  key,
  base = PULSE_PERIOD_MS,
  jitter = PULSE_JITTER,
) {
  const h = hash32(String(key));
  const periodUnit = (h & 0xffff) / 0x10000,
    offsetUnit = (h >>> 16) / 0x10000;
  const period = base * (1 - jitter + 2 * jitter * periodUnit);
  return { period, offset: offsetUnit * period };
}

// Alternate a subtle light/dark overlay; reduced motion stays static. Without a
// key every polygon shares one 500 ms beat (the original behaviour); with a key
// the beat gets that polygon's own period and phase.
export function subdivisionPulseAlpha(time, reducedMotion = false, key) {
  if (reducedMotion) return REDUCED_MOTION_ALPHA;
  if (key === undefined)
    return Math.floor(time / PULSE_PERIOD_MS) % 2 === 0
      ? PULSE_ALPHA
      : -PULSE_ALPHA;
  const { period, offset } = pulseTiming(key);
  return Math.floor((time + offset) / period) % 2 === 0
    ? PULSE_ALPHA
    : -PULSE_ALPHA;
}
