import { ttcRoute, resultJson } from '@/lib/ttc/route'
import { rpc } from '@/lib/ttc/rpc'
import { jsonBody, oneOf, str, uuid } from '@/lib/ttc/validate'

type P = { id: string }
export const POST = ttcRoute<P>('admin', async (req, ctx, { id }) => {
  const b = await jsonBody(req)
  return resultJson(await rpc('ttc_add_identifier', { p_account_id: ctx.accountId, p_person_id: uuid(id, 'id'),
    p_kind: oneOf(b.kind, 'kind', ['whatsapp', 'tradingview', 'email'] as const), p_value: str(b.value, 'value', 200), p_actor: ctx.userId }))
})
// DELETE ?identifier_id=  retires an identifier (history kept)
export const DELETE = ttcRoute<P>('admin', async (req, ctx) => {
  const idf = new URL(req.url).searchParams.get('identifier_id')
  return resultJson(await rpc('ttc_remove_identifier', { p_account_id: ctx.accountId, p_identifier_id: uuid(idf, 'identifier_id'), p_actor: ctx.userId }))
})
