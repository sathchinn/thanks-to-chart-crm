import { NextResponse } from 'next/server'
import { ttcRoute, errorJson } from '@/lib/ttc/route'
import { uuid } from '@/lib/ttc/validate'

export const GET = ttcRoute<{ id: string }>('admin', async (_r, ctx, { id }) => {
  const [p, a, r] = await Promise.all([
    ctx.supabase.from('ttc_payment').select('*').eq('id', uuid(id, 'id')).eq('account_id', ctx.accountId).maybeSingle(),
    ctx.supabase.from('ttc_payment_audit').select('*').eq('payment_id', id).eq('account_id', ctx.accountId).order('created_at'),
    ctx.supabase.from('ttc_payment_refund').select('*').eq('payment_id', id).eq('account_id', ctx.accountId) ])
  if (!p.data) return errorJson('not_found', 'Payment not found', 404)
  return NextResponse.json({ data: { payment: p.data, history: a.data, refunds: r.data } })
})
