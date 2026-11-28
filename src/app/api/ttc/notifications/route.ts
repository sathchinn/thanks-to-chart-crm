import { NextResponse } from 'next/server'
import { ttcRoute } from '@/lib/ttc/route'
import { jsonBody, pageParams, isUuid, ValidationError } from '@/lib/ttc/validate'
import { filterExpr } from '@/lib/ttc/filters-db'
import type { FieldMap } from '@/lib/ttc/filters'

const TYPES = ['conversation_assigned', 'new_customer', 'trial_requested'] as const
const FIELDS: FieldMap = {
  type: { type: 'enum', col: 'type', values: TYPES },
  created_at: { type: 'date', col: 'created_at' },
  read_at: { type: 'date', col: 'read_at' },
}
// GET ?unread=1&filter= — the caller's own notification history (RLS: user_id = auth.uid()), exact counts.
export const GET = ttcRoute('viewer', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const { limit, offset } = pageParams(sp)
  let q = ctx.supabase.from('notifications').select('id, type, title, body, conversation_id, contact_id, read_at, created_at', { count: 'exact' })
    .eq('account_id', ctx.accountId).eq('user_id', ctx.userId).order('created_at', { ascending: false }).range(offset, offset + limit - 1)
  if (sp.get('unread') === '1') q = q.is('read_at', null)
  const fx = await filterExpr(sp, FIELDS, ctx.supabase, ctx.accountId); if (fx) q = q.or(fx)
  const { data, count, error } = await q
  if (error) throw new Error('database_error')
  const unread = await ctx.supabase.from('notifications').select('id', { count: 'exact', head: true }).eq('account_id', ctx.accountId).eq('user_id', ctx.userId).is('read_at', null)
  return NextResponse.json({ data, page: { limit, offset, total: count ?? 0 }, unread: unread.count ?? 0 })
})
// POST { ids: uuid[] } | { all: true } — mark read (own rows only; column-level grant allows read_at only).
export const POST = ttcRoute('viewer', async (req, ctx) => {
  const b = await jsonBody(req)
  let q = ctx.supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('account_id', ctx.accountId).eq('user_id', ctx.userId).is('read_at', null)
  if (b.all !== true) {
    if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 100 || !b.ids.every(isUuid)) throw new ValidationError('ids must be 1-100 UUIDs or all:true')
    q = q.in('id', b.ids as string[])
  }
  const { error } = await q
  if (error) throw new Error('database_error')
  return NextResponse.json({ data: { ok: true } })
})
