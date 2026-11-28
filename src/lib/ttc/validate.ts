// Tiny server-side validators (no dependency). Every route validates with these.
export class ValidationError extends Error {
  constructor(message: string) { super(message); this.name = 'ValidationError' }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)

export function uuid(v: unknown, name: string): string {
  if (!isUuid(v)) throw new ValidationError(`${name} must be a UUID`)
  return v
}
export function optUuid(v: unknown, name: string): string | null {
  return v == null || v === '' ? null : uuid(v, name)
}
export function str(v: unknown, name: string, max = 500): string {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new ValidationError(`${name} is required (max ${max} chars)`)
  return stripControl(v.trim())
}
export function optStr(v: unknown, name: string, max = 500): string | null {
  return v == null || v === '' ? null : str(v, name, max)
}
export function oneOf<T extends string>(v: unknown, name: string, allowed: readonly T[]): T {
  if (typeof v !== 'string' || !allowed.includes(v as T)) throw new ValidationError(`${name} must be one of: ${allowed.join(', ')}`)
  return v as T
}
export function isoDate(v: unknown, name: string): string {
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) throw new ValidationError(`${name} must be an ISO-8601 timestamp`)
  return new Date(v).toISOString()
}
export function dateOnly(v: unknown, name: string): string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw new ValidationError(`${name} must be YYYY-MM-DD`)
  return v
}
export function int(v: unknown, name: string, min: number, max: number): number {
  const n = typeof v === 'string' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) throw new ValidationError(`${name} must be an integer ${min}..${max}`)
  return n
}
export function pageParams(sp: URLSearchParams, defaultLimit = 25): { limit: number; offset: number } {
  const limit = sp.has('limit') ? int(sp.get('limit'), 'limit', 1, 100) : defaultLimit
  const offset = sp.has('offset') ? int(sp.get('offset'), 'offset', 0, 100000) : 0
  return { limit, offset }
}
/** Remove control characters (keeps \n and \t). */
export function stripControl(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
}
export async function jsonBody(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text()
  if (text.length > 64_000) throw new ValidationError('body too large')
  try {
    const v = JSON.parse(text || '{}')
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error()
    return v as Record<string, unknown>
  } catch { throw new ValidationError('body must be a JSON object') }
}
