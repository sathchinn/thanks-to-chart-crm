import { NextResponse } from 'next/server'
import { ttcRoute, resultJson, errorJson } from '@/lib/ttc/route'
import { rpc } from '@/lib/ttc/rpc'
import { jsonBody, oneOf, optStr, optUuid, uuid } from '@/lib/ttc/validate'

type P = { id: string }
export const GET = ttcRoute<P>('viewer', async (_r, ctx, { id }) => {
  const [i, ev] = await Promise.all([
    ctx.supabase.from('ttc_action_item').select('*').eq('id', uuid(id, 'id')).eq('account_id', ctx.accountId).maybeSingle(),
    ctx.supabase.from('ttc_action_item_event').select('*').eq('item_id', id).eq('account_id', ctx.accountId).order('created_at') ])
  if (!i.data) return errorJson('not_found', 'Item not found', 404)
  return NextResponse.json({ data: { item: i.data, history: ev.data } })
})
// PATCH { status?, owner_id? (null = unassign), priority?, note? }  (agent+)
export const PATCH = ttcRoute<P>('agent', async (req, ctx, { id }) => {
  const b = await jsonBody(req)
  return resultJson(await rpc('ttc_action_update', { p_account_id: ctx.accountId, p_item_id: uuid(id, 'id'), p_actor: ctx.userId,
    p_status: b.status === undefined ? null : oneOf(b.status, 'status', ['open', 'in_progress', 'done', 'dismissed'] as const),
    p_owner: optUuid(b.owner_id, 'owner_id'), p_set_owner: 'owner_id' in b,
    p_priority: b.priority === undefined ? null : oneOf(b.priority, 'priority', ['low', 'normal', 'high', 'urgent'] as const), p_note: optStr(b.note, 'note', 500) }))
})
