import { NextResponse } from 'next/server'
import { filterExpr } from '@/lib/ttc/filters-db'
import type { FieldMap } from '@/lib/ttc/filters'
import { ttcRoute } from '@/lib/ttc/route'
import { oneOf, pageParams } from '@/lib/ttc/validate'

const STATUSES = ['pending', 'under_review', 'approved', 'active', 'expired', 'rejected', 'revoked'] as const
const FIELDS: FieldMap = {
  status: { type: 'enum', col: 'access_status', values: STATUSES },
  product: { type: 'text', col: 'product' },
  username: { type: 'text', col: 'username_norm' },
  requested_at: { type: 'date', col: 'requested_at' },
  expires_at: { type: 'date', col: 'expires_at' },
}
export const GET = ttcRoute('viewer', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const { limit, offset } = pageParams(sp)
  let q = ctx.supabase.from('ttc_trial').select('*', { count: 'exact' }).eq('account_id', ctx.accountId).is('superseded_by', null)
    .order('requested_at', { ascending: false }).range(offset, offset + limit - 1)
  if (sp.has('status')) q = q.eq('access_status', oneOf(sp.get('status'), 'status', STATUSES))
  if (sp.has('expiring')) { // shortcut: active trials expiring within N days
    const n = Math.min(Math.max(parseInt(sp.get('expiring') ?? '3', 10) || 3, 0), 365)
    q = q.eq('access_status', 'active').gte('expires_at', new Date().toISOString()).lte('expires_at', new Date(Date.now() + n * 864e5).toISOString())
  }
  { const fx = await filterExpr(sp, FIELDS, ctx.supabase, ctx.accountId); if (fx) q = q.or(fx) }
  const { data, count, error } = await q
  if (error) throw new Error('database_error')
  return NextResponse.json({ data, page: { limit, offset, total: count ?? 0 } })
})
