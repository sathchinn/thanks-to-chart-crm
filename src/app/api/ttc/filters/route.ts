import { NextResponse } from 'next/server'
import { ttcRoute, errorJson } from '@/lib/ttc/route'
import { jsonBody, oneOf, str, uuid } from '@/lib/ttc/validate'
import { parseFilter, type FieldMap } from '@/lib/ttc/filters'
import { supabaseAdmin } from '@/lib/flows/admin-client'

const MODULES = ['people', 'inbox', 'pipeline', 'trials', 'bookings', 'payments', 'broadcasts', 'notifications', 'automations', 'dashboard'] as const
// Shape-check only: per-module field maps are enforced when the filter is applied. Unknown module fields fail there.
const ANY: FieldMap = new Proxy({}, { has: () => true, get: () => ({ type: 'text', col: 'x' }) }) as FieldMap

// GET ?module=&segments=1 — saved filters visible to the account (RLS).
export const GET = ttcRoute('viewer', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  let q = ctx.supabase.from('ttc_saved_filter').select('id, module, name, definition, is_segment, created_at').eq('account_id', ctx.accountId).order('name').limit(200)
  if (sp.has('module')) q = q.eq('module', oneOf(sp.get('module'), 'module', MODULES))
  if (sp.get('segments') === '1') q = q.eq('is_segment', true)
  const { data, error } = await q
  if (error) throw new Error('database_error')
  return NextResponse.json({ data })
})
// POST { module, name, definition, is_segment? } — upsert by name (agent+).
export const POST = ttcRoute('agent', async (req, ctx) => {
  const b = await jsonBody(req)
  const definition = JSON.stringify(b.definition ?? null)
  parseFilter(definition, ANY) // structural validation (depth, size, operators shape)
  const { data, error } = await supabaseAdmin().from('ttc_saved_filter').upsert({
    account_id: ctx.accountId, module: oneOf(b.module, 'module', MODULES), name: str(b.name, 'name', 80), definition: b.definition,
    is_segment: b.is_segment === true, created_by: ctx.userId,
  }, { onConflict: 'account_id,module,name' }).select('id').single()
  if (error) throw new Error('database_error')
  return NextResponse.json({ data: { id: data.id } }, { status: 201 })
})
// DELETE ?id= (agent+)
export const DELETE = ttcRoute('agent', async (req, ctx) => {
  const id = uuid(new URL(req.url).searchParams.get('id'), 'id')
  const { error, count } = await supabaseAdmin().from('ttc_saved_filter').delete({ count: 'exact' }).eq('id', id).eq('account_id', ctx.accountId)
  if (error) throw new Error('database_error')
  return count ? NextResponse.json({ data: { deleted: true } }) : errorJson('not_found', 'Saved filter not found', 404)
})
