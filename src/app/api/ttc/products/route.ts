import { NextResponse } from 'next/server'
import { ttcRoute, errorJson } from '@/lib/ttc/route'
import { int, jsonBody, oneOf, optStr, pageParams, str, uuid } from '@/lib/ttc/validate'
import { supabaseAdmin } from '@/lib/flows/admin-client'

const KINDS = ['trial', 'subscription', 'training', 'other'] as const
export const GET = ttcRoute('agent', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const { limit, offset } = pageParams(sp, 100)
  let q = ctx.supabase.from('ttc_product').select('*', { count: 'exact' }).eq('account_id', ctx.accountId).order('name').range(offset, offset + limit - 1)
  if (sp.get('active') === '1') q = q.eq('active', true)
  const { data, count, error } = await q
  if (error) throw new Error('database_error')
  return NextResponse.json({ data, page: { limit, offset, total: count ?? 0 } })
})
const body = async (req: Request) => {
  const b = await jsonBody(req)
  return {
    sku: str(b.sku, 'sku', 40), name: str(b.name, 'name', 120), description: optStr(b.description, 'description', 500),
    kind: oneOf(b.kind ?? 'subscription', 'kind', KINDS), amount_minor: int(b.amount_minor, 'amount_minor', 1, 1e10), tax_minor: b.tax_minor == null ? 0 : int(b.tax_minor, 'tax_minor', 0, 1e10),
    currency: str(b.currency, 'currency', 3).toUpperCase(), duration_days: b.duration_days == null ? null : int(b.duration_days, 'duration_days', 1, 3650), active: b.active !== false,
  }
}
// POST create (admin). Currency is stored per product and never converted.
export const POST = ttcRoute('admin', async (req, ctx) => {
  const row = await body(req)
  if (!/^[A-Z]{3}$/.test(row.currency)) return errorJson('invalid_request', 'currency must be a 3-letter ISO code', 400)
  const { data, error } = await supabaseAdmin().from('ttc_product').insert({ ...row, account_id: ctx.accountId }).select('id').single()
  if (error) return error.code === '23505' ? errorJson('conflict', 'SKU already exists', 409) : errorJson('database_error', 'Could not create product', 500)
  return NextResponse.json({ data: { id: data.id } }, { status: 201 })
})
// PATCH ?id= { active?, name?, description? } — price/currency are immutable (create a new SKU to change pricing).
export const PATCH = ttcRoute('admin', async (req, ctx) => {
  const id = uuid(new URL(req.url).searchParams.get('id'), 'id')
  const b = await jsonBody(req)
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (b.active !== undefined) patch.active = b.active === true
  if (b.name !== undefined) patch.name = str(b.name, 'name', 120)
  if (b.description !== undefined) patch.description = optStr(b.description, 'description', 500)
  const { data, error } = await supabaseAdmin().from('ttc_product').update(patch).eq('id', id).eq('account_id', ctx.accountId).select('id')
  if (error) throw new Error('database_error')
  return data?.length ? NextResponse.json({ data: { id } }) : errorJson('not_found', 'Product not found', 404)
})
