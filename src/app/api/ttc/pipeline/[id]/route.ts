import { NextResponse } from 'next/server'
import { ttcRoute, errorJson } from '@/lib/ttc/route'
import { jsonBody, oneOf, optStr, uuid } from '@/lib/ttc/validate'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { STAGES } from '@/lib/ttc/pipeline'

// POST { to, reason? } — manual stage change (drag-and-drop). Manual moves are allowed between any of the five stages.
export const POST = ttcRoute<{ id: string }>('agent', async (req, ctx, { id }) => {
  const b = await jsonBody(req)
  const to = oneOf(b.to, 'to', STAGES.map((s) => s.key))
  const { data, error } = await supabaseAdmin().rpc('ttc_move_deal', { p_account_id: ctx.accountId, p_deal_id: uuid(id, 'id'), p_to_key: to, p_source: 'manual', p_reason: optStr(b.reason, 'reason', 300), p_actor: ctx.userId })
  if (error) throw new Error('database_error')
  if (data === 'not_found') return errorJson('not_found', 'Deal not found', 404)
  if (data === 'invalid_stage') return errorJson('invalid_request', 'Invalid stage', 400)
  return NextResponse.json({ data: { result: data } })
})
