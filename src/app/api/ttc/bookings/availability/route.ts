import { NextResponse } from 'next/server'
import { ttcRoute } from '@/lib/ttc/route'
import { dateOnly, str } from '@/lib/ttc/validate'
import { supabaseAdmin } from '@/lib/flows/admin-client'

// GET ?type=demo&from=YYYY-MM-DD&to=YYYY-MM-DD  (max 62 days)
export const GET = ttcRoute('viewer', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const { data, error } = await supabaseAdmin().rpc('ttc_get_availability', { p_account_id: ctx.accountId,
    p_type_key: str(sp.get('type'), 'type', 30), p_from: dateOnly(sp.get('from'), 'from'), p_to: dateOnly(sp.get('to'), 'to') })
  if (error) throw new Error('database_error')
  return NextResponse.json({ data })
})
