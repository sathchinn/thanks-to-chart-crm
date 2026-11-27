// Pure retry helpers for the inbound worker.

export interface BackoffOptions {
  baseMs?: number
  maxMs?: number
  jitter?: number // 0..1 fraction, e.g. 0.2 = ±20%
}

/** Exponential backoff with jitter. `random` injectable for tests. */
export function computeBackoffMs(
  attempts: number,
  opts: BackoffOptions = {},
  random: () => number = Math.random,
): number {
  const base = opts.baseMs ?? 5_000
  const max = opts.maxMs ?? 15 * 60_000
  const jitter = opts.jitter ?? 0.2
  const exp = Math.min(max, base * 2 ** Math.max(0, attempts - 1))
  const delta = exp * jitter * (random() * 2 - 1)
  return Math.max(0, Math.round(exp + delta))
}

/** Short, secret-free error summary safe to store and show operators. */
export function safeErrorSummary(err: unknown, max = 300): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/g, 'Bearer [redacted]')
    .replace(/\bEA[A-Za-z0-9]{20,}\b/g, '[redacted-token]')
    .replace(/(access_token|apikey|secret|password)=([^&\s]+)/gi, '$1=[redacted]')
    .replace(/\+?\d{10,15}/g, '[number]')
    .slice(0, max)
}
