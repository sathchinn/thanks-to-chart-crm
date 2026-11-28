import { NextResponse } from 'next/server'
import { ttcRoute, errorJson } from '@/lib/ttc/route'
import { oneOf, pageParams, uuid } from '@/lib/ttc/validate'
import { supabaseAdmin } from '@/lib/flows/admin-client'

const OUTCOMES = ['interested', 'not_interested', 'no_answer', 'call_back', 'wrong_number', 'other'] as const
// GET ?q=&kind=&outcome=&due=1 — every note / call across customers, newest first (RLS-scoped, exact counts).
// due=1 -> follow-ups that are due now or overdue and not done.
export const GET = ttcRoute('viewer', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const { limit, offset } = pageParams(sp)
  let q = ctx.supabase.from('ttc_person_note').select('id, person_id, body, kind, outcome, follow_up_at, follow_up_done_at, created_at, ttc_person(display_name)', { count: 'exact' })
    .eq('account_id', ctx.accountId).order('created_at', { ascending: false }).range(offset, offset + limit - 1)
  const text = (sp.get('q') ?? '').trim().replace(/[%,()"\\]/g, '').slice(0, 60)
  if (text) q = q.ilike('body', `%${text}%`)
  if (sp.has('kind')) q = q.eq('kind', oneOf(sp.get('kind'), 'kind', ['note', 'call'] as const))
  if (sp.has('outcome')) q = q.eq('outcome', oneOf(sp.get('outcome'), 'outcome', OUTCOMES))
  if (sp.get('due') === '1') q = q.not('follow_up_at', 'is', null).is('follow_up_done_at', null).lte('follow_up_at', new Date().toISOString())
  const { data, count, error } = await q
  if (error) throw new Error('database_error')
  return NextResponse.json({ data, page: { limit, offset, total: count ?? 0 } })
})
// PATCH ?id= { done: boolean } — mark a follow-up done / reopen it (agent+).
export const PATCH = ttcRoute('agent', async (req, ctx) => {
  const id = uuid(new URL(req.url).searchParams.get('id'), 'id')
  const b = (await req.json().catch(() => ({}))) as { done?: unknown }
  const { data, error } = await supabaseAdmin().from('ttc_person_note').update({ follow_up_done_at: b.done === false ? null : new Date().toISOString() })
    .eq('id', id).eq('account_id', ctx.accountId).not('follow_up_at', 'is', null).select('id')
  if (error) throw new Error('database_error')
  return data?.length ? NextResponse.json({ data: { id } }) : errorJson('not_found', 'Follow-up not found', 404)
})
