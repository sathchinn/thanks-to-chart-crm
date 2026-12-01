import { NextResponse } from 'next/server'
import { requireApiKey } from '@/lib/auth/api-context'
import { toApiErrorResponse } from '@/lib/api/v1/respond'
import { jsonBody, ValidationError } from '@/lib/ttc/validate'
import { parseWpPayload } from '@/lib/ttc/wp-sync'
import { syncWpBooking } from '@/lib/ttc/wa-journey-server'
import { checkRateLimit } from '@/lib/rate-limit'

// WordPress -> CRM sync. Bearer API key with scope `bookings:write` (server-to-server only).
// Idempotent: key = wp booking id + event + version. Safe to retry; never creates duplicate bookings/contacts/notifications.
export async function POST(request: Request) {
  try {
    const key = await requireApiKey(request, 'bookings:write')
    if (!checkRateLimit(`wpsync:${key.keyId}`, { limit: 120, windowMs: 60_000 }).success) return NextResponse.json({ error: { code: 'rate_limited', message: 'Too many requests' } }, { status: 429 })
    const p = parseWpPayload(await jsonBody(request), process.env.TTC_WP_DEFAULT_CC ?? '91')
    const r = await syncWpBooking(key.supabase, key.accountId, p)
    if (r.result !== 'ok') return NextResponse.json({ error: { code: String(r.result), message: `Sync rejected: ${String(r.result)}` } }, { status: r.result === 'slot_conflict' ? 409 : 422 })
    return NextResponse.json({ data: r }, { status: r.replayed ? 200 : r.created ? 201 : 200 })
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: { code: 'bad_request', message: e.message } }, { status: 400 })
    if (e instanceof Error && e.message === 'database_error') return NextResponse.json({ error: { code: 'database_error', message: 'Database operation failed' } }, { status: 500 })
    return toApiErrorResponse(e)
  }
}
