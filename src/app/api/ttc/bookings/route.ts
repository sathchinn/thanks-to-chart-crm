import { NextResponse } from 'next/server'
import { qualifyNow } from '@/lib/ttc/pipeline'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { filterExpr } from '@/lib/ttc/filters-db'
import type { FieldMap } from '@/lib/ttc/filters'
import { ttcRoute, resultJson } from '@/lib/ttc/route'
import { rpc } from '@/lib/ttc/rpc'
import { isoDate, jsonBody, oneOf, optStr, optUuid, pageParams, str } from '@/lib/ttc/validate'

const STATUSES = ['pending', 'confirmed', 'cancelled', 'completed', 'no_show'] as const
const FIELDS: FieldMap = {
  status: { type: 'enum', col: 'status', values: STATUSES },
  source: { type: 'enum', col: 'source', values: ['admin', 'whatsapp', 'wordpress', 'api'] },
  type_id: { type: 'uuid', col: 'type_id' },
  starts_at: { type: 'date', col: 'starts_at' },
}
// Calendar feed: GET ?from=ISO&to=ISO&status=&person_id=  (viewer+, RLS-scoped)
export const GET = ttcRoute('viewer', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const { limit, offset } = pageParams(sp)
  let q = ctx.supabase.from('ttc_booking').select('*, ttc_booking_type(key, name, duration_minutes)', { count: 'exact' })
    .eq('account_id', ctx.accountId).order('starts_at').range(offset, offset + limit - 1)
  if (sp.has('from')) q = q.gte('starts_at', isoDate(sp.get('from'), 'from'))
  if (sp.has('to')) q = q.lt('starts_at', isoDate(sp.get('to'), 'to'))
  if (sp.has('status')) q = q.eq('status', oneOf(sp.get('status'), 'status', STATUSES))
  if (sp.has('person_id')) q = q.eq('person_id', optUuid(sp.get('person_id'), 'person_id') as string)
  { const fx = await filterExpr(sp, FIELDS, ctx.supabase, ctx.accountId); if (fx) q = q.or(fx) }
  const { data, count, error } = await q
  if (error) throw new Error('database_error')
  return NextResponse.json({ data, page: { limit, offset, total: count ?? 0 } })
})
// Manual/admin booking. admin_override skips hours/notice checks, never the overlap constraint.
export const POST = ttcRoute('agent', async (req, ctx) => {
  const b = await jsonBody(req)
  const override = b.admin_override === true
  const created = await rpc('ttc_create_booking', { p_account_id: ctx.accountId, p_type_key: str(b.type_key, 'type_key', 30),
    p_starts_at: isoDate(b.starts_at, 'starts_at'), p_contact_id: optUuid(b.contact_id, 'contact_id'), p_person_id: optUuid(b.person_id, 'person_id'),
    p_source: 'admin', p_external_ref: null, p_idempotency_key: optStr(b.idempotency_key, 'idempotency_key', 100), p_actor: ctx.userId,
    p_customer_tz: optStr(b.customer_timezone, 'customer_timezone', 64), p_notes: optStr(b.notes, 'notes', 1000), p_admin_override: override })
  if (created.result === 'ok') await qualifyNow(supabaseAdmin(), ctx.accountId, { contactId: optUuid(b.contact_id, 'contact_id'), personId: optUuid(b.person_id, 'person_id') })
  return resultJson(created)
})
