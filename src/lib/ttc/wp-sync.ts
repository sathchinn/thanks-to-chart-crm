// WordPress -> CRM booking sync: pure validation/mapping (no I/O, node-testable).
import { ValidationError, optStr, str } from './validate.ts'

export const WP_STATUSES = ['pending', 'confirmed', 'cancelled'] as const
export const PAYMENT_STATUSES = ['free', 'unpaid', 'pending', 'paid', 'failed', 'refunded', 'venue'] as const
export type WpStatus = (typeof WP_STATUSES)[number]
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number]

export interface WpSyncPayload {
  wp_booking_id: string; version: number; event: string
  program_id: string; program_title: string; training_format: string | null; duration_minutes: number
  starts_at: string; customer_name: string | null; customer_email: string | null
  phone_digits: string | null; phone_raw: string | null; notes: string | null
  amount_minor: number | null; mrp_minor: number | null; currency: string
  status: WpStatus; payment_status: PaymentStatus; payment_mode: string | null; payment_ref: string | null
  wp_status: string | null; created_at: string | null; expires_at: string | null
  journey: string | null; join_info: string | null
}

/** Digits-only international number, or null when it cannot be trusted.
 *  "+91 98765 43210" and "0091…" keep their country code; a bare 10-digit Indian mobile gets defaultCc. */
export function normalizeWpPhone(raw: unknown, defaultCc = '91'): string | null {
  if (typeof raw !== 'string') return null
  let s = raw.trim().replace(/[\s().-]/g, '')
  if (!s) return null
  if (s.startsWith('+')) s = s.slice(1)
  else if (s.startsWith('00')) s = s.slice(2)
  else if (/^0\d{10}$/.test(s) && defaultCc === '91') s = defaultCc + s.slice(1)
  else if (/^[6-9]\d{9}$/.test(s) && defaultCc === '91') s = defaultCc + s
  else return null // ambiguous national number: do not guess a country
  if (!/^[1-9]\d{7,14}$/.test(s)) return null
  return s
}

const num = (v: unknown, name: string, max = 1e9): number | null => {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n < 0 || n > max) throw new ValidationError(`${name} is invalid`)
  return n
}
/** Rupee amount (may be fractional) -> minor units, rounded. */
export const toMinor = (v: unknown, name: string): number | null => { const n = num(v, name); return n == null ? null : Math.round(n * 100) }

export function parseWpPayload(b: Record<string, unknown>, defaultCc = '91'): WpSyncPayload {
  const id = str(b.wp_booking_id, 'wp_booking_id', 64)
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new ValidationError('wp_booking_id is invalid')
  const starts = str(b.starts_at, 'starts_at', 40)
  if (Number.isNaN(Date.parse(starts))) throw new ValidationError('starts_at must be an ISO timestamp')
  const status = str(b.status, 'status', 20) as WpStatus
  if (!WP_STATUSES.includes(status)) throw new ValidationError('status is invalid')
  const amount = toMinor(b.amount, 'amount'), mrp = toMinor(b.mrp, 'mrp')
  let pay = str(b.payment_status, 'payment_status', 20) as PaymentStatus
  if (!PAYMENT_STATUSES.includes(pay)) throw new ValidationError('payment_status is invalid')
  if (amount === 0 && pay === 'unpaid') pay = 'free'
  const dur = num(b.duration_minutes ?? 60, 'duration_minutes', 480) ?? 60
  const iso = (v: unknown, n: string) => { const s = optStr(v, n, 40); if (s && Number.isNaN(Date.parse(s))) throw new ValidationError(`${n} must be an ISO timestamp`); return s }
  const cur = (optStr(b.currency, 'currency', 3) ?? 'INR').toUpperCase()
  if (!/^[A-Z]{3}$/.test(cur)) throw new ValidationError('currency is invalid')
  return {
    wp_booking_id: id, version: Math.floor(num(b.version ?? 0, 'version', 9e15) ?? 0), event: optStr(b.event, 'event', 40) ?? 'updated',
    program_id: str(b.program_id, 'program_id', 40), program_title: str(b.program_title, 'program_title', 160),
    training_format: optStr(b.training_format, 'training_format', 40), duration_minutes: Math.max(5, Math.round(dur)),
    starts_at: new Date(starts).toISOString(), customer_name: optStr(b.customer_name, 'customer_name', 120),
    customer_email: optStr(b.customer_email, 'customer_email', 200), phone_raw: optStr(b.customer_phone, 'customer_phone', 40),
    phone_digits: normalizeWpPhone(b.customer_phone, defaultCc), notes: optStr(b.notes, 'notes', 1000),
    amount_minor: amount, mrp_minor: mrp, currency: cur, status, payment_status: pay,
    payment_mode: optStr(b.payment_mode, 'payment_mode', 40), payment_ref: optStr(b.payment_ref, 'payment_ref', 120),
    wp_status: optStr(b.wp_status, 'wp_status', 40), created_at: iso(b.created_at, 'created_at'), expires_at: iso(b.expires_at, 'expires_at'),
    journey: optStr(b.journey, 'journey', 30), join_info: optStr(b.join_info, 'join_info', 300),
  }
}

/** Stable key: same WordPress event+version always maps to the same key (retry-safe). */
export const syncIdempotencyKey = (p: Pick<WpSyncPayload, 'wp_booking_id' | 'event' | 'version'>) =>
  `wp:${p.wp_booking_id}:${p.event}:${p.version}`
