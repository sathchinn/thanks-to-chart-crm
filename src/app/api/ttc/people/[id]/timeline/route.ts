import { NextResponse } from 'next/server'
import { ttcRoute } from '@/lib/ttc/route'
import { int, isoDate, uuid } from '@/lib/ttc/validate'
import { supabaseAdmin } from '@/lib/flows/admin-client'

type P = { id: string }
// Unified history. Payment/audit detail is included, so admin+.
export const GET = ttcRoute<P>('admin', async (req, ctx, { id }) => {
  const sp = new URL(req.url).searchParams
  const { data, error } = await supabaseAdmin().rpc('ttc_person_timeline', {
    p_account_id: ctx.accountId, p_person_id: uuid(id, 'id'),
    p_limit: sp.has('limit') ? int(sp.get('limit'), 'limit', 1, 200) : 50, p_before: sp.has('before') ? isoDate(sp.get('before'), 'before') : null })
  if (error) throw new Error('database_error')
  const rows = data ?? []
  return NextResponse.json({ data: rows, page: { next_before: rows.length ? rows[rows.length - 1].occurred_at : null } })
})
