import { NextResponse } from 'next/server'
import { qualifyNow } from '@/lib/ttc/pipeline'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { ttcRoute, resultJson, errorJson } from '@/lib/ttc/route'
import { rpc } from '@/lib/ttc/rpc'
import { jsonBody, oneOf, optStr, uuid } from '@/lib/ttc/validate'

type P = { id: string }
export const GET = ttcRoute<P>('viewer', async (_r, ctx, { id }) => {
  const [t, ev] = await Promise.all([
    ctx.supabase.from('ttc_trial').select('*').eq('id', uuid(id, 'id')).eq('account_id', ctx.accountId).maybeSingle(),
    ctx.supabase.from('ttc_trial_event').select('*').eq('trial_id', id).eq('account_id', ctx.accountId).order('created_at') ])
  if (!t.data) return errorJson('not_found', 'Trial not found', 404)
  return NextResponse.json({ data: { trial: t.data, history: ev.data } })
})
// POST { to: under_review|approved|rejected|revoked, note }  (admin). 'active' is only reachable via access confirmation.
export const POST = ttcRoute<P>('admin', async (req, ctx, { id }) => {
  const b = await jsonBody(req)
  const res = await rpc('ttc_trial_transition', { p_account_id: ctx.accountId, p_trial_id: uuid(id, 'id'),
    p_to: oneOf(b.to, 'to', ['under_review', 'approved', 'rejected', 'revoked'] as const), p_actor: ctx.userId, p_note: optStr(b.note, 'note', 500) })
  if (res.result === 'ok') { // rejection / approval is a verified event: re-evaluate the person's deal now
    const { data: t } = await supabaseAdmin().from('ttc_trial').select('person_id').eq('id', id).eq('account_id', ctx.accountId).maybeSingle()
    if (t?.person_id) await qualifyNow(supabaseAdmin(), ctx.accountId, { personId: t.person_id as string })
  }
  return resultJson(res)
})
