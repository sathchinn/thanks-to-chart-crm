import { NextResponse } from 'next/server'
import { ttcRoute, resultJson, errorJson } from '@/lib/ttc/route'
import { rpc } from '@/lib/ttc/rpc'
import { isoDate, jsonBody, oneOf, optStr, uuid } from '@/lib/ttc/validate'

type P = { id: string }
export const GET = ttcRoute<P>('viewer', async (_r, ctx, { id }) => {
  const [b, ev] = await Promise.all([
    ctx.supabase.from('ttc_booking').select('*, ttc_booking_type(key, name), contacts(id, name, phone, email)').eq('id', uuid(id, 'id')).eq('account_id', ctx.accountId).maybeSingle(),
    ctx.supabase.from('ttc_booking_event').select('*').eq('booking_id', id).eq('account_id', ctx.accountId).order('created_at') ])
  if (!b.data) return errorJson('not_found', 'Booking not found', 404)
  return NextResponse.json({ data: { booking: b.data, history: ev.data } })
})
// POST { action: confirm|cancel|complete|no_show|reschedule|link_contact (contact_id), starts_at?, note?, admin_override? }
export const POST = ttcRoute<P>('agent', async (req, ctx, { id }) => {
  const b = await jsonBody(req)
  const action = oneOf(b.action, 'action', ['confirm', 'cancel', 'complete', 'no_show', 'reschedule', 'link_contact'] as const)
  if (action === 'link_contact') return resultJson(await rpc('ttc_booking_link_contact', { p_account_id: ctx.accountId, p_booking_id: uuid(id, 'id'), p_contact_id: uuid(b.contact_id, 'contact_id'), p_actor: ctx.userId }))
  if (['confirm', 'cancel', 'reschedule'].includes(action)) {
    // WordPress is the source of truth for website/WhatsApp bookings: changing them here would diverge from WordPress.
    const { data: cur } = await ctx.supabase.from('ttc_booking').select('source').eq('id', uuid(id, 'id')).eq('account_id', ctx.accountId).maybeSingle()
    if (!cur) return errorJson('not_found', 'Booking not found', 404)
    if (cur.source === 'wordpress') return errorJson('managed_in_wordpress', 'This booking is managed in WordPress. Change it there; the CRM updates automatically.', 409)
  }
  if (action === 'reschedule') {
    return resultJson(await rpc('ttc_reschedule_booking', { p_account_id: ctx.accountId, p_booking_id: uuid(id, 'id'),
      p_new_starts_at: isoDate(b.starts_at, 'starts_at'), p_actor: ctx.userId, p_admin_override: b.admin_override === true }))
  }
  const to = { confirm: 'confirmed', cancel: 'cancelled', complete: 'completed', no_show: 'no_show' }[action]
  return resultJson(await rpc('ttc_booking_transition', { p_account_id: ctx.accountId, p_booking_id: uuid(id, 'id'), p_to: to, p_actor: ctx.userId, p_note: optStr(b.note, 'note', 500) }))
})
