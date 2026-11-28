import { NextResponse } from 'next/server'
import { ttcRoute, errorJson } from '@/lib/ttc/route'
import { jsonBody, optUuid, optStr, uuid, pageParams } from '@/lib/ttc/validate'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { seedDeals } from '@/lib/ttc/pipeline'
import { filterExpr } from '@/lib/ttc/filters-db'
import type { FieldMap } from '@/lib/ttc/filters'

const FIELDS: FieldMap = {
  status: { type: 'enum', col: 'status', values: ['open', 'won', 'lost'] },
  value: { type: 'number', col: 'value' },
  created_at: { type: 'date', col: 'created_at' },
  stage_changed_at: { type: 'date', col: 'stage_changed_at' },
  assigned_to: { type: 'uuid', col: 'assigned_to' },
}
async function ensure(accountId: string, userId: string) {
  const { data, error } = await supabaseAdmin().rpc('ttc_ensure_sales_pipeline', { p_account_id: accountId, p_user_id: userId })
  if (error || !data) throw new Error('database_error')
  return data as string
}

// GET: board = the five stages + deals (RLS-scoped, filterable, paginated per request). Creates the pipeline on first use.
export const GET = ttcRoute('viewer', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const { limit, offset } = pageParams(sp, 100)
  const pipelineId = await ensure(ctx.accountId, ctx.userId)
  await seedDeals(supabaseAdmin(), ctx.accountId).catch((e) => console.error('[ttc] seedDeals failed:', (e as Error).message)) // linked customers appear as New Lead
  const { data: stages, error: se } = await ctx.supabase.from('pipeline_stages').select('id, name, position, color, stage_key').eq('pipeline_id', pipelineId).order('position')
  if (se) throw new Error('database_error')
  let q = ctx.supabase.from('deals').select('id, title, value, currency, status, stage_id, stage_locked, stage_changed_at, contact_id, conversation_id, assigned_to, created_at, contacts(name, phone_number)', { count: 'exact' })
    .eq('account_id', ctx.accountId).eq('pipeline_id', pipelineId).order('stage_changed_at', { ascending: false }).range(offset, offset + limit - 1)
  const stage = sp.get('stage'); if (stage) q = q.eq('stage_id', uuid(stage, 'stage'))
  const fx = await filterExpr(sp, FIELDS, ctx.supabase, ctx.accountId, 'contact_id'); if (fx) q = q.or(fx)
  const { data, count, error } = await q
  if (error) throw new Error('database_error')
  // Links: customer profile (person) and latest conversation per card.
  const cids = [...new Set((data ?? []).map((d) => d.contact_id as string))]
  const personOf = new Map<string, string>(), convOf = new Map<string, string>()
  if (cids.length) {
    const [cp, cv] = await Promise.all([
      ctx.supabase.from('ttc_contact_person').select('contact_id, person_id').eq('account_id', ctx.accountId).in('contact_id', cids),
      ctx.supabase.from('conversations').select('id, contact_id, last_message_at').eq('account_id', ctx.accountId).in('contact_id', cids).order('last_message_at', { ascending: false, nullsFirst: false }),
    ])
    for (const r of cp.data ?? []) personOf.set(r.contact_id as string, r.person_id as string)
    for (const r of cv.data ?? []) if (!convOf.has(r.contact_id as string)) convOf.set(r.contact_id as string, r.id as string)
  }
  const deals = (data ?? []).map((d) => ({ ...d, person_id: personOf.get(d.contact_id as string) ?? null, conversation_id: (d.conversation_id as string | null) ?? convOf.get(d.contact_id as string) ?? null }))
  // Exact per-stage totals (database counts, not the page contents).
  const totals = Object.fromEntries(await Promise.all((stages ?? []).map(async (s) => {
    let c = ctx.supabase.from('deals').select('id', { count: 'exact', head: true }).eq('account_id', ctx.accountId).eq('stage_id', s.id)
    if (fx) c = c.or(fx)
    return [s.id as string, (await c).count ?? 0] as const
  })))
  return NextResponse.json({ data: { pipeline_id: pipelineId, stages, deals, totals }, page: { limit, offset, total: count ?? 0 } })
})

// POST: create a deal in New Lead for a contact (or the contact linked to a person), optionally tied to a conversation.
export const POST = ttcRoute('agent', async (req, ctx) => {
  const b = await jsonBody(req)
  const db = supabaseAdmin()
  let contactId = optUuid(b.contact_id, 'contact_id')
  const personId = optUuid(b.person_id, 'person_id')
  if (!contactId && personId) {
    const { data } = await db.from('ttc_contact_person').select('contact_id').eq('account_id', ctx.accountId).eq('person_id', personId).limit(1).maybeSingle()
    contactId = (data?.contact_id as string) ?? null
  }
  if (!contactId) return errorJson('invalid_request', 'contact_id or a person with a linked contact is required', 400)
  const { data: contact } = await db.from('contacts').select('id, name').eq('id', contactId).eq('account_id', ctx.accountId).maybeSingle()
  if (!contact) return errorJson('not_found', 'Contact not found', 404)
  const conversationId = optUuid(b.conversation_id, 'conversation_id')
  if (conversationId) {
    const { data: cv } = await db.from('conversations').select('id').eq('id', conversationId).eq('account_id', ctx.accountId).maybeSingle()
    if (!cv) return errorJson('not_found', 'Conversation not found', 404)
  }
  const pipelineId = await ensure(ctx.accountId, ctx.userId)
  const { data: st } = await db.from('pipeline_stages').select('id').eq('pipeline_id', pipelineId).eq('stage_key', 'new_lead').single()
  const value = Number(b.value ?? 0)
  if (!Number.isFinite(value) || value < 0 || value > 1e9) return errorJson('invalid_request', 'value must be a non-negative number', 400)
  const { data, error } = await db.from('deals').insert({
    account_id: ctx.accountId, user_id: ctx.userId, is_ttc: true, pipeline_id: pipelineId, stage_id: st!.id, contact_id: contactId, conversation_id: conversationId,
    title: optStr(b.title, 'title', 200) ?? (contact.name as string | null) ?? 'New deal', value, currency: optStr(b.currency, 'currency', 3)?.toUpperCase() ?? 'INR',
  }).select('id').single()
  if (error) return error.code === '23505' ? errorJson('conflict', 'An open deal already exists for this contact', 409) : errorJson('database_error', 'Could not create deal', 500)
  return NextResponse.json({ data: { id: data.id } }, { status: 201 })
})
