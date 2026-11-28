import { NextResponse } from 'next/server'
import { qualifyNow } from '@/lib/ttc/pipeline'
import { filterExpr } from '@/lib/ttc/filters-db'
import type { FieldMap } from '@/lib/ttc/filters'
import { ttcRoute, resultJson, errorJson } from '@/lib/ttc/route'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { rpc } from '@/lib/ttc/rpc'
import { jsonBody, optStr, optUuid, oneOf, pageParams, str } from '@/lib/ttc/validate'

const STATUSES = ['pending', 'under_review', 'approved', 'active', 'expired', 'rejected', 'revoked'] as const
const FIELDS: FieldMap = {
  status: { type: 'enum', col: 'access_status', values: STATUSES },
  product: { type: 'text', col: 'product' },
  username: { type: 'text', col: 'username_norm' },
  requested_at: { type: 'date', col: 'requested_at' },
  expires_at: { type: 'date', col: 'expires_at' },
}
export const GET = ttcRoute('viewer', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const { limit, offset } = pageParams(sp)
  let q = ctx.supabase.from('ttc_trial').select('*', { count: 'exact' }).eq('account_id', ctx.accountId).is('superseded_by', null)
    .order('requested_at', { ascending: false }).range(offset, offset + limit - 1)
  if (sp.has('status')) q = q.eq('access_status', oneOf(sp.get('status'), 'status', STATUSES))
  if (sp.has('expiring')) { // shortcut: active trials expiring within N days
    const n = Math.min(Math.max(parseInt(sp.get('expiring') ?? '3', 10) || 3, 0), 365)
    q = q.eq('access_status', 'active').gte('expires_at', new Date().toISOString()).lte('expires_at', new Date(Date.now() + n * 864e5).toISOString())
  }
  { const fx = await filterExpr(sp, FIELDS, ctx.supabase, ctx.accountId); if (fx) q = q.or(fx) }
  const { data, count, error } = await q
  if (error) throw new Error('database_error')
  return NextResponse.json({ data, page: { limit, offset, total: count ?? 0 } })
})

// POST { username, person_id | contact_id, whatsapp? } — create a trial request (eligibility + duplicate rules run in SQL).
// Idempotent: the key is derived from contact + username, so a double click replays the first result.
export const POST = ttcRoute('agent', async (req, ctx) => {
  const b = await jsonBody(req)
  const db = supabaseAdmin()
  let contactId = optUuid(b.contact_id, 'contact_id')
  const personId = optUuid(b.person_id, 'person_id')
  if (!contactId && personId) {
    const { data } = await db.from('ttc_contact_person').select('contact_id').eq('account_id', ctx.accountId).eq('person_id', personId).limit(1).maybeSingle()
    contactId = (data?.contact_id as string) ?? null
  }
  if (!contactId) return errorJson('invalid_request', 'A person with a linked WhatsApp contact (or contact_id) is required', 400)
  const { data: contact } = await db.from('contacts').select('phone').eq('id', contactId).eq('account_id', ctx.accountId).maybeSingle()
  if (!contact) return errorJson('not_found', 'Contact not found', 404)
  const username = str(b.username, 'username', 60)
  const r = await rpc('ttc_request_trial', { p_account_id: ctx.accountId, p_contact_id: contactId,
    p_whatsapp: optStr(b.whatsapp, 'whatsapp', 30) ?? (contact.phone as string | null), p_username: username,
    p_idempotency_key: `manual:${contactId}:${username.toLowerCase()}` })
  // Business outcomes of ttc_request_trial (not in the generic status map).
  if (r.result === 'reserved') await qualifyNow(db, ctx.accountId, { contactId })
  if (r.result === 'reserved') return NextResponse.json({ data: r }, { status: 201 })
  if (['in_progress', 'already_used', 'username_linked_elsewhere'].includes(r.result)) return errorJson(r.result, ({ in_progress: 'A trial is already in progress for this person', already_used: 'This person has already used their trial', username_linked_elsewhere: 'That username belongs to another person; a duplicate review was opened' } as Record<string, string>)[r.result]!, 409)
  return resultJson(r)
})
