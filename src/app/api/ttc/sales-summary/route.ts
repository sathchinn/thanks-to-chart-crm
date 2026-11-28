import { NextResponse } from 'next/server'
import { ttcRoute } from '@/lib/ttc/route'
import { isoDate } from '@/lib/ttc/validate'

// GET ?from=&to= — sales facts from OUR data only: funnel counts, verified revenue per currency (never converted),
// bookings by source. No advertising metrics are produced (no ad platform is connected).
const CAP = 50_000
export const GET = ttcRoute('viewer', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const to = sp.has('to') ? isoDate(sp.get('to'), 'to') : new Date().toISOString()
  const from = sp.has('from') ? isoDate(sp.get('from'), 'from') : new Date(Date.now() - 30 * 864e5).toISOString()
  const a = ctx.accountId, db = ctx.supabase
  const { data: stages } = await db.from('pipeline_stages').select('id, name, stage_key, position, pipelines!inner(is_ttc, account_id)').eq('pipelines.is_ttc', true).eq('pipelines.account_id', a).order('position')
  const funnel = await Promise.all((stages ?? []).map(async (s) => ({
    stage: s.name as string, key: s.stage_key as string,
    count: (await db.from('deals').select('id', { count: 'exact', head: true }).eq('account_id', a).eq('stage_id', s.id).gte('created_at', from).lt('created_at', to)).count ?? 0,
  })))
  const sources = await Promise.all(['admin', 'whatsapp', 'wordpress', 'api'].map(async (src) => ({
    source: src, count: (await db.from('ttc_booking').select('id', { count: 'exact', head: true }).eq('account_id', a).eq('source', src).gte('created_at', from).lt('created_at', to)).count ?? 0,
  })))
  // Revenue is admin-readable (RLS). Page through rows and sum per currency in minor units.
  const revenue: Record<string, { paid_minor: number; refunded_minor: number; count: number }> = {}
  let truncated = false, restricted = false, seen = 0
  for (let off = 0; ; off += 1000) {
    const { data, error } = await db.from('ttc_payment').select('currency, amount_minor, refunded_minor').eq('account_id', a).in('status', ['paid', 'partially_refunded', 'refunded'])
      .gte('paid_at', from).lt('paid_at', to).order('id').range(off, off + 999)
    if (error) { restricted = true; break }
    for (const r of data ?? []) {
      const c = (revenue[r.currency as string] ??= { paid_minor: 0, refunded_minor: 0, count: 0 })
      c.paid_minor += Number(r.amount_minor); c.refunded_minor += Number(r.refunded_minor); c.count++
    }
    seen += data?.length ?? 0
    if ((data?.length ?? 0) < 1000) break
    if (seen >= CAP) { truncated = true; break }
  }
  return NextResponse.json({ data: { range: { from, to }, funnel, bookingsBySource: sources, revenue: restricted ? null : revenue, revenueTruncated: truncated } })
})
