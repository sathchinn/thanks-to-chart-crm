import { ttcRoute, resultJson } from '@/lib/ttc/route'
import { rpc } from '@/lib/ttc/rpc'
import { jsonBody, optStr, optUuid, uuid } from '@/lib/ttc/validate'

// Manual, reviewed merge only. Never invoked automatically.
export const POST = ttcRoute('admin', async (req, ctx) => {
  const b = await jsonBody(req)
  return resultJson(await rpc('ttc_merge_persons', { p_account_id: ctx.accountId, p_keep: uuid(b.keep_person_id, 'keep_person_id'),
    p_drop: uuid(b.drop_person_id, 'drop_person_id'), p_actor: ctx.userId, p_review_id: optUuid(b.review_id, 'review_id'), p_note: optStr(b.note, 'note', 500) }))
}, { writesPerMinute: 10 })
