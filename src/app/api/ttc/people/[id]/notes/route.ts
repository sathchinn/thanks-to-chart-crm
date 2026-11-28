import { NextResponse } from 'next/server'
import { ttcRoute, errorJson } from '@/lib/ttc/route'
import { isoDate, jsonBody, oneOf, str, uuid } from '@/lib/ttc/validate'
import { supabaseAdmin } from '@/lib/flows/admin-client'

const OUTCOMES = ['interested', 'not_interested', 'no_answer', 'call_back', 'wrong_number', 'other'] as const
type P = { id: string }
export const GET = ttcRoute<P>('viewer', async (_r, ctx, { id }) => {
  const { data, error } = await ctx.supabase.from('ttc_person_note').select('*').eq('account_id', ctx.accountId).eq('person_id', uuid(id, 'id')).order('created_at', { ascending: false }).limit(100)
  if (error) throw new Error('database_error')
  return NextResponse.json({ data })
})
export const POST = ttcRoute<P>('agent', async (req, ctx, { id }) => {
  const b = await jsonBody(req)
  const body = str(b.body, 'body', 5000)
  // Optional call-log fields (migration 067). Only sent when provided so plain notes work without it.
  const extra: Record<string, unknown> = {}
  if (b.kind !== undefined) extra.kind = oneOf(b.kind, 'kind', ['note', 'call'] as const)
  if (b.outcome) extra.outcome = oneOf(b.outcome, 'outcome', OUTCOMES)
  if (b.follow_up_at) extra.follow_up_at = isoDate(b.follow_up_at, 'follow_up_at')
  const db = supabaseAdmin()
  const { data: p } = await db.from('ttc_person').select('id').eq('id', uuid(id, 'id')).eq('account_id', ctx.accountId).maybeSingle()
  if (!p) return errorJson('not_found', 'Person not found', 404)
  const { data, error } = await db.from('ttc_person_note').insert({ account_id: ctx.accountId, person_id: id, author_id: ctx.userId, body, ...extra }).select('id').single()
  if (error) throw new Error('database_error')
  return NextResponse.json({ data }, { status: 201 })
})
