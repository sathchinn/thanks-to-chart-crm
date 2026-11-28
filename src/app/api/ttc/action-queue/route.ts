import { NextResponse } from 'next/server'
import { ttcRoute } from '@/lib/ttc/route'
import { oneOf, pageParams } from '@/lib/ttc/validate'

const TYPES = ['trial_approval', 'duplicate_review', 'booking_confirmation', 'payment_reconciliation', 'access_failure', 'access_manual_step', 'trial_expiring', 'follow_up', 'other'] as const
const STATUSES = ['open', 'in_progress', 'done', 'dismissed'] as const
export const GET = ttcRoute('viewer', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const { limit, offset } = pageParams(sp)
  let q = ctx.supabase.from('ttc_action_item').select('*', { count: 'exact' }).eq('account_id', ctx.accountId)
    .order('priority_rank', { ascending: false }).order('created_at').range(offset, offset + limit - 1)
  const st = sp.get('status') ?? 'open'
  q = st === 'all' ? q : q.eq('status', oneOf(st, 'status', STATUSES))
  if (sp.has('type')) q = q.eq('type', oneOf(sp.get('type'), 'type', TYPES))
  if (sp.get('mine') === '1') q = q.eq('owner_id', ctx.userId)
  const { data, count, error } = await q
  if (error) throw new Error('database_error')
  return NextResponse.json({ data, page: { limit, offset, total: count ?? 0 } })
})
