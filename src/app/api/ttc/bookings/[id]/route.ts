import { NextResponse } from 'next/server'
import { ttcRoute, resultJson, errorJson } from '@/lib/ttc/route'
import { rpc } from '@/lib/ttc/rpc'
import { isoDate, jsonBody, oneOf, optStr, uuid } from '@/lib/ttc/validate'

type P = { id: string }
export const GET = ttcRoute<P>('viewer', async (_r, ctx, { id }) => {
  const [b, ev] = await Promise.all([
    ctx.supabase.from('ttc_booking').select('*, ttc_booking_type(key, name)').eq('id', uuid(id, 'id')).eq('account_id', ctx.accountId).maybeSingle(),
    ctx.supabase.from('ttc_booking_event').select('*').eq('booking_id', id).eq('account_id', ctx.accountId).order('created_at') ])
  if (!b.data) return errorJson('not_found', 'Booking not found', 404)
  return NextResponse.json({ data: { booking: b.data, history: ev.data } })
})
// POST { action: confirm|cancel|complete|no_show|reschedule, starts_at?, note?, admin_override? }
export const POST = ttcRoute<P>('agent', async (req, ctx, { id }) => {
  const b = await jsonBody(req)
  const action = oneOf(b.action, 'action', ['confirm', 'cancel', 'complete', 'no_show', 'reschedule'] as const)
  if (action === 'reschedule') {
    return resultJson(await rpc('ttc_reschedule_booking', { p_account_id: ctx.accountId, p_booking_id: uuid(id, 'id'),
      p_new_starts_at: isoDate(b.starts_at, 'starts_at'), p_actor: ctx.userId, p_admin_override: b.admin_override === true }))
  }
  const to = { confirm: 'confirmed', cancel: 'cancelled', complete: 'completed', no_show: 'no_show' }[action]
  return resultJson(await rpc('ttc_booking_transition', { p_account_id: ctx.accountId, p_booking_id: uuid(id, 'id'), p_to: to, p_actor: ctx.userId, p_note: optStr(b.note, 'note', 500) }))
})
