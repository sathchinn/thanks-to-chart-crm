import { NextResponse } from 'next/server'
import { ttcRoute } from '@/lib/ttc/route'
import { oneOf, pageParams } from '@/lib/ttc/validate'

export const GET = ttcRoute('viewer', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const { limit, offset } = pageParams(sp)
  const status = oneOf(sp.get('status') ?? 'open', 'status', ['open', 'resolved', 'dismissed'] as const)
  const { data, count, error } = await ctx.supabase.from('ttc_duplicate_review').select('*', { count: 'exact' })
    .eq('account_id', ctx.accountId).eq('status', status).order('created_at', { ascending: false }).range(offset, offset + limit - 1)
  if (error) throw new Error('database_error')
  return NextResponse.json({ data, page: { limit, offset, total: count ?? 0 } })
})
