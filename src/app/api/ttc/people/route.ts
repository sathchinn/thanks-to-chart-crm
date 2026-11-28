import { NextResponse } from 'next/server'
import { filterExpr } from '@/lib/ttc/filters-db'
import type { FieldMap } from '@/lib/ttc/filters'
import { ttcRoute } from '@/lib/ttc/route'
import { isoDate, pageParams } from '@/lib/ttc/validate'

const FIELDS: FieldMap = {}
// GET /api/ttc/people?q=&limit=&offset=  (RLS-scoped read; viewer+)
export const GET = ttcRoute('viewer', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const { limit, offset } = pageParams(sp)
  const q = (sp.get('q') ?? '').trim().toLowerCase().replace(/[%,()]/g, '').slice(0, 60)
  let ids: string[] | null = null
  if (q) {
    const { data, error } = await ctx.supabase.from('ttc_identifier').select('person_id')
      .eq('account_id', ctx.accountId).is('valid_to', null).ilike('value_norm', `%${q}%`).limit(200)
    if (error) throw new Error('database_error')
    ids = [...new Set((data ?? []).map((r) => r.person_id as string))]
    if (!ids.length) return NextResponse.json({ data: [], page: { limit, offset, total: 0 } })
  }
  let query = ctx.supabase.from('ttc_person')
    .select('id, display_name, tags, custom_fields, created_at, ttc_identifier(id, kind, value_norm, valid_to)', { count: 'exact' })
    .eq('account_id', ctx.accountId).eq('status', 'active').order('created_at', { ascending: false }).range(offset, offset + limit - 1)
  if (ids) query = query.in('id', ids)
  if (sp.has('from')) query = query.gte('created_at', isoDate(sp.get('from'), 'from'))
  if (sp.has('to')) query = query.lt('created_at', isoDate(sp.get('to'), 'to'))
  { const fx = await filterExpr(sp, FIELDS, ctx.supabase, ctx.accountId, 'id'); if (fx) query = query.or(fx) }
  const { data, count, error } = await query
  if (error) throw new Error('database_error')
  return NextResponse.json({ data, page: { limit, offset, total: count ?? 0 } })
})

// POST /api/ttc/people/backfill-style: create people for existing contacts (admin)
export const POST = ttcRoute('admin', async (_req, ctx) => {
  const { data, error } = await (await import('@/lib/flows/admin-client')).supabaseAdmin()
    .rpc('ttc_backfill_people', { p_account_id: ctx.accountId })
  if (error) throw new Error('database_error')
  return NextResponse.json({ data: { created: data } })
}, { writesPerMinute: 5 })
