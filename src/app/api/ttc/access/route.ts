import { NextResponse } from 'next/server'
import { ttcRoute, resultJson } from '@/lib/ttc/route'
import { rpc } from '@/lib/ttc/rpc'
import { isoDate, jsonBody, oneOf, optStr, optUuid, pageParams, uuid } from '@/lib/ttc/validate'

const STATUSES = ['pending_grant', 'active', 'suspended', 'pending_revoke', 'revoked', 'expired', 'failed'] as const
export const GET = ttcRoute('viewer', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const { limit, offset } = pageParams(sp)
  let q = ctx.supabase.from('ttc_access_grant').select('*', { count: 'exact' }).eq('account_id', ctx.accountId).order('created_at', { ascending: false }).range(offset, offset + limit - 1)
  if (sp.has('status')) q = q.eq('status', oneOf(sp.get('status'), 'status', STATUSES))
  if (sp.has('person_id')) q = q.eq('person_id', uuid(sp.get('person_id'), 'person_id'))
  if (sp.has('source_id')) q = q.eq('source_id', uuid(sp.get('source_id'), 'source_id'))
  const { data, count, error } = await q
  if (error) throw new Error('database_error')
  return NextResponse.json({ data, page: { limit, offset, total: count ?? 0 } })
})
// Manual grant request (paid/manual entitlements). Idempotent per person/product/provider.
export const POST = ttcRoute('admin', async (req, ctx) => {
  const b = await jsonBody(req)
  const source = oneOf(b.source_type ?? 'manual', 'source_type', ['manual', 'payment'] as const)
  return resultJson(await rpc('ttc_access_grant_request', { p_account_id: ctx.accountId, p_person_id: uuid(b.person_id, 'person_id'), p_product: optStr(b.product, 'product', 60) ?? 'default',
    p_provider: optStr(b.provider, 'provider', 60) ?? 'tradingview_manual', p_source_type: source, p_source_id: optUuid(b.source_id, 'source_id'),
    p_expires_at: b.expires_at ? isoDate(b.expires_at, 'expires_at') : null, p_actor: ctx.userId }))
})
