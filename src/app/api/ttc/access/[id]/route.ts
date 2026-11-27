import { NextResponse } from 'next/server'
import { ttcRoute, resultJson, errorJson } from '@/lib/ttc/route'
import { rpc } from '@/lib/ttc/rpc'
import { isoDate, jsonBody, oneOf, optStr, uuid } from '@/lib/ttc/validate'

type P = { id: string }
export const GET = ttcRoute<P>('viewer', async (_r, ctx, { id }) => {
  const [g, ev] = await Promise.all([
    ctx.supabase.from('ttc_access_grant').select('*').eq('id', uuid(id, 'id')).eq('account_id', ctx.accountId).maybeSingle(),
    ctx.supabase.from('ttc_access_event').select('*').eq('grant_id', id).eq('account_id', ctx.accountId).order('created_at') ])
  if (!g.data) return errorJson('not_found', 'Grant not found', 404)
  return NextResponse.json({ data: { grant: g.data, history: ev.data } })
})
// POST { action: revoke|extend|suspend|resume|confirm|fail, ... }  (admin)
//  revoke/extend/suspend/resume -> request an external change (explicit manual step in the queue)
//  confirm -> operator confirms the external step was done (external_ref optional)
//  fail    -> record that it could not be done (retryable=false abandons a grant)
export const POST = ttcRoute<P>('admin', async (req, ctx, { id }) => {
  const b = await jsonBody(req)
  const action = oneOf(b.action, 'action', ['revoke', 'extend', 'suspend', 'resume', 'confirm', 'fail'] as const)
  const base = { p_account_id: ctx.accountId, p_grant_id: uuid(id, 'id'), p_actor: ctx.userId }
  if (action === 'confirm') return resultJson(await rpc('ttc_access_confirm', { ...base, p_external_ref: optStr(b.external_ref, 'external_ref', 200) }))
  if (action === 'fail') return resultJson(await rpc('ttc_access_fail', { ...base, p_error: optStr(b.error, 'error', 500) ?? 'unspecified', p_retryable: b.retryable !== false }))
  return resultJson(await rpc('ttc_access_request_change', { ...base, p_action: action, p_new_expires_at: action === 'extend' ? isoDate(b.expires_at, 'expires_at') : null, p_note: optStr(b.note, 'note', 500) }))
})
