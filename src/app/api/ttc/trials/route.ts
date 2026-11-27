import { NextResponse } from 'next/server'
import { ttcRoute } from '@/lib/ttc/route'
import { oneOf, pageParams } from '@/lib/ttc/validate'

const STATUSES = ['pending', 'under_review', 'approved', 'active', 'expired', 'rejected', 'revoked'] as const
export const GET = ttcRoute('viewer', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const { limit, offset } = pageParams(sp)
  let q = ctx.supabase.from('ttc_trial').select('*', { count: 'exact' }).eq('account_id', ctx.accountId).is('superseded_by', null)
    .order('requested_at', { ascending: false }).range(offset, offset + limit - 1)
  if (sp.has('status')) q = q.eq('access_status', oneOf(sp.get('status'), 'status', STATUSES))
  const { data, count, error } = await q
  if (error) throw new Error('database_error')
  return NextResponse.json({ data, page: { limit, offset, total: count ?? 0 } })
})
