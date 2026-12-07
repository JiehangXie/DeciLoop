/**
 * Numbers as the surfaces show them: short, stable in width, and free of
 * locale puzzles the surrounding text already answers.
 * @module deciloop/client/format
 */

/** One decimal below ten percent, none above, so small probabilities stay readable. */
export function percent(value: number): string {
  const scaled = Math.max(0, Math.min(1, value)) * 100
  if (scaled === 0) return '0%'
  if (scaled < 10) return `${scaled.toFixed(1)}%`
  return `${Math.round(scaled)}%`
}

/** Milliseconds under one second stay exact; beyond that, tenths of a second. */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`
}

/** Thousands as k, millions as M; small counts stay exact. */
export function count(value: number): string {
  const safe = Math.max(0, value)
  if (safe < 1000) return `${Math.round(safe)}`
  if (safe < 1_000_000) return `${(safe / 1000).toFixed(safe < 10_000 ? 1 : 0)}k`
  return `${(safe / 1_000_000).toFixed(1)}M`
}

/** Two decimals, with a leading zero kept: 0.62, not .62. */
export function decimal(value: number): string {
  return value.toFixed(2)
}
