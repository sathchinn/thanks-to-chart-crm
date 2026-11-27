import { ttcRoute, resultJson } from '@/lib/ttc/route'
import { rpc } from '@/lib/ttc/rpc'
import { jsonBody, optStr, uuid } from '@/lib/ttc/validate'

// POST { note } => dismiss a flagged duplicate (not the same person / reviewed)
export const POST = ttcRoute<{ id: string }>('admin', async (req, ctx, { id }) => {
  const b = await jsonBody(req)
  return resultJson(await rpc('ttc_dismiss_review', { p_account_id: ctx.accountId, p_review_id: uuid(id, 'id'), p_actor: ctx.userId, p_note: optStr(b.note, 'note', 500) }))
})
