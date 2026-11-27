import { NextResponse } from 'next/server'
import { ttcRoute, errorJson } from '@/lib/ttc/route'
import { jsonBody, uuid, ValidationError } from '@/lib/ttc/validate'
import { supabaseAdmin } from '@/lib/flows/admin-client'

type P = { id: string }
// GET person with identifiers, trials, bookings, payments(admin only), access (RLS-scoped)
export const GET = ttcRoute<P>('viewer', async (_req, ctx, { id }) => {
  uuid(id, 'id')
  const s = ctx.supabase
  const [person, trials, bookings, access] = await Promise.all([
    s.from('ttc_person').select('*, ttc_identifier(*), ttc_contact_person(contact_id)').eq('id', id).eq('account_id', ctx.accountId).maybeSingle(),
    s.from('ttc_trial').select('*').eq('person_id', id).eq('account_id', ctx.accountId).order('requested_at', { ascending: false }),
    s.from('ttc_booking').select('*').eq('person_id', id).eq('account_id', ctx.accountId).order('starts_at', { ascending: false }).limit(50),
    s.from('ttc_access_grant').select('*').eq('person_id', id).eq('account_id', ctx.accountId).order('created_at', { ascending: false }),
  ])
  if (!person.data) return errorJson('not_found', 'Person not found', 404)
  return NextResponse.json({ data: { person: person.data, trials: trials.data, bookings: bookings.data, access: access.data } })
})

// PATCH tags / custom_fields / display_name (agent+). Audited.
export const PATCH = ttcRoute<P>('agent', async (req, ctx, { id }) => {
  uuid(id, 'id')
  const b = await jsonBody(req)
  const patch: Record<string, unknown> = {}
  if (b.tags !== undefined) {
    if (!Array.isArray(b.tags) || b.tags.length > 50 || b.tags.some((t) => typeof t !== 'string' || t.length > 40)) throw new ValidationError('tags must be up to 50 strings (max 40 chars)')
    patch.tags = [...new Set((b.tags as string[]).map((t) => t.trim()).filter(Boolean))]
  }
  if (b.custom_fields !== undefined) {
    if (!b.custom_fields || typeof b.custom_fields !== 'object' || Array.isArray(b.custom_fields) || JSON.stringify(b.custom_fields).length > 8000) throw new ValidationError('custom_fields must be an object (<8KB)')
    patch.custom_fields = b.custom_fields
  }
  if (b.display_name !== undefined) {
    if (typeof b.display_name !== 'string' || b.display_name.length > 120) throw new ValidationError('display_name too long')
    patch.display_name = b.display_name.trim() || null
  }
  if (!Object.keys(patch).length) throw new ValidationError('nothing to update')
  const db = supabaseAdmin()
  const { data, error } = await db.from('ttc_person').update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', id).eq('account_id', ctx.accountId).eq('status', 'active').select('id')
  if (error) throw new Error('database_error')
  if (!data?.length) return errorJson('not_found', 'Person not found', 404)
  await db.from('ttc_person_audit').insert({ account_id: ctx.accountId, person_id: id, event: 'profile_updated', actor_id: ctx.userId, detail: { fields: Object.keys(patch) } })
  return NextResponse.json({ data: { id } })
})
