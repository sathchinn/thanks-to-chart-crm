import { NextResponse } from 'next/server'
import { requireApiKey } from '@/lib/auth/api-context'
import { toApiErrorResponse } from '@/lib/api/v1/respond'
import { rpc, httpStatusFor } from '@/lib/ttc/rpc'
import { isoDate, jsonBody, optStr, str, ValidationError, dateOnly } from '@/lib/ttc/validate'
import { createClient } from '@supabase/supabase-js'
import { parseInternationalPhone } from '@/lib/whatsapp/phone-utils'
import { findExistingContact } from '@/lib/contacts/dedupe'

// Additive endpoint for external sites (e.g. a WordPress form). It is NOT the contract of the
// existing production WordPress handler (not supplied) and does not replace it.
// POST: create a pending booking (idempotent on external_ref). GET: free slots.
export async function GET(request: Request) {
  try {
    const key = await requireApiKey(request, 'bookings:write')
    const sp = new URL(request.url).searchParams
    const { data, error } = await createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
      .rpc('ttc_get_availability', { p_account_id: key.accountId, p_type_key: str(sp.get('type'), 'type', 30), p_from: dateOnly(sp.get('from'), 'from'), p_to: dateOnly(sp.get('to'), 'to') })
    if (error) throw new Error('database_error')
    return NextResponse.json({ data })
  } catch (e) { return mapErr(e) }
}

export async function POST(request: Request) {
  try {
    const key = await requireApiKey(request, 'bookings:write')
    const b = await jsonBody(request)
    const phone = parseInternationalPhone(str(b.phone, 'phone', 30))
    if (!phone) throw new ValidationError('phone must be an international number')
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
    const contact = await findExistingContact(db, key.accountId, phone)
    // Unknown phone => booking without contact link; staff link it in the queue. No contact is invented here.
    const r = await rpc('ttc_create_booking', { p_account_id: key.accountId, p_type_key: str(b.type_key, 'type_key', 30), p_starts_at: isoDate(b.starts_at, 'starts_at'),
      p_contact_id: contact?.id ?? null, p_person_id: null, p_source: 'wordpress', p_external_ref: str(b.external_ref, 'external_ref', 100), p_idempotency_key: null,
      p_actor: null, p_customer_tz: optStr(b.customer_timezone, 'customer_timezone', 64), p_notes: optStr(b.notes, 'notes', 1000), p_admin_override: false })
    const status = httpStatusFor(r.result)
    return status === 200 ? NextResponse.json({ data: r }, { status: r.replayed ? 200 : 201 }) : NextResponse.json({ error: { code: r.result, message: `Booking rejected: ${r.result}` } }, { status })
  } catch (e) { return mapErr(e) }
}

function mapErr(e: unknown) {
  if (e instanceof ValidationError) return NextResponse.json({ error: { code: 'bad_request', message: e.message } }, { status: 400 })
  return toApiErrorResponse(e)
}
