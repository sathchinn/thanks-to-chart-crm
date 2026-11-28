import { NextResponse } from 'next/server'
import { qualifyNow } from '@/lib/ttc/pipeline'
import { filterExpr } from '@/lib/ttc/filters-db'
import type { FieldMap } from '@/lib/ttc/filters'
import { ttcRoute, resultJson, errorJson } from '@/lib/ttc/route'
import { rpc } from '@/lib/ttc/rpc'
import { int, isoDate, jsonBody, oneOf, optStr, optUuid, pageParams, str } from '@/lib/ttc/validate'
import { createPaymentLink, PaymentsDisabledError } from '@/lib/ttc/payments/providers'
import { supabaseAdmin } from '@/lib/flows/admin-client'

const STATUSES = ['created', 'pending', 'paid', 'failed', 'cancelled', 'refunded', 'partially_refunded'] as const
const FIELDS: FieldMap = {
  status: { type: 'enum', col: 'status', values: STATUSES },
  provider: { type: 'enum', col: 'provider', values: ['razorpay', 'stripe'] },
  currency: { type: 'text', col: 'currency' },
  amount: { type: 'number', col: 'amount_minor' },
  paid_at: { type: 'date', col: 'paid_at' },
  created_at: { type: 'date', col: 'created_at' },
}
// Admin payment visibility (RLS also restricts these tables to admin+).
export const GET = ttcRoute('admin', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const { limit, offset } = pageParams(sp)
  let q = ctx.supabase.from('ttc_payment').select('id, person_id, booking_id, provider, mode, amount_minor, tax_minor, currency, refunded_minor, status, provider_payment_id, link_url, paid_at, created_at', { count: 'exact' })
    .eq('account_id', ctx.accountId).order('created_at', { ascending: false }).range(offset, offset + limit - 1)
  if (sp.has('status')) q = q.eq('status', oneOf(sp.get('status'), 'status', STATUSES))
  if (sp.has('person_id')) q = q.eq('person_id', optUuid(sp.get('person_id'), 'person_id') as string)
  const dateCol = sp.get('status') === 'paid' ? 'paid_at' : 'created_at' // a paid KPI is about when it was paid
  if (sp.has('from')) q = q.gte(dateCol, isoDate(sp.get('from'), 'from'))
  if (sp.has('to')) q = q.lt(dateCol, isoDate(sp.get('to'), 'to'))
  { const fx = await filterExpr(sp, FIELDS, ctx.supabase, ctx.accountId); if (fx) q = q.or(fx) }
  const { data, count, error } = await q
  if (error) throw new Error('database_error')
  return NextResponse.json({ data, page: { limit, offset, total: count ?? 0 } })
})

// Create a payment record, and a TEST-mode link only if payments_enabled and test keys exist.
// The record is NEVER marked paid here; only a verified provider event can do that.
export const POST = ttcRoute('admin', async (req, ctx) => {
  const b = await jsonBody(req)
  const db = supabaseAdmin()
  // Catalogue: product_id supplies amount / tax / currency / description (still overridable only by omission, never mixed).
  const productId = optUuid(b.product_id, 'product_id')
  let amount: number, tax: number, currency: string, description: string | null
  if (productId) {
    const { data: prod } = await db.from('ttc_product').select('amount_minor, tax_minor, currency, name, active').eq('id', productId).eq('account_id', ctx.accountId).maybeSingle()
    if (!prod) return errorJson('not_found', 'Product not found', 404)
    if (!prod.active) return errorJson('conflict', 'Product is inactive', 409)
    amount = Number(prod.amount_minor); tax = Number(prod.tax_minor); currency = prod.currency as string; description = (prod.name as string)
  } else {
    amount = int(b.amount_minor, 'amount_minor', 1, 1e10); tax = b.tax_minor == null ? 0 : int(b.tax_minor, 'tax_minor', 0, 1e10)
    currency = str(b.currency, 'currency', 3).toUpperCase(); description = optStr(b.description, 'description', 250)
  }
  // Razorpay for India (INR), Stripe for international, unless the caller picks explicitly.
  const provider = b.provider ? oneOf(b.provider, 'provider', ['razorpay', 'stripe'] as const) : currency === 'INR' ? 'razorpay' : 'stripe'
  const created = await rpc('ttc_payment_create', { p_account_id: ctx.accountId, p_person_id: optUuid(b.person_id, 'person_id'), p_booking_id: optUuid(b.booking_id, 'booking_id'),
    p_provider: provider, p_amount_minor: amount, p_tax_minor: tax,
    p_currency: currency, p_description: description, p_idempotency_key: optStr(b.idempotency_key, 'idempotency_key', 100), p_actor: ctx.userId })
  if (created.result !== 'ok' || created.replayed) return resultJson(created)
  if (created.payment_id && optUuid(b.person_id, 'person_id')) await qualifyNow(db, ctx.accountId, { personId: optUuid(b.person_id, 'person_id') })
  if (productId) await db.from('ttc_payment').update({ product_id: productId }).eq('id', created.payment_id as string).eq('account_id', ctx.accountId)
  const { data: s } = await db.rpc('ttc_settings_get', { p_account_id: ctx.accountId })
  if (!(s as { payments_enabled?: boolean } | null)?.payments_enabled) {
    return NextResponse.json({ data: { ...created, link: null, note: 'payments disabled; record created without a payment link' } }, { status: 201 })
  }
  try {
    const link = await createPaymentLink(provider, { paymentId: created.payment_id as string, amountMinor: amount, currency, description: description ?? 'TTC payment' })
    await rpc('ttc_payment_attach_link', { p_account_id: ctx.accountId, p_payment_id: created.payment_id, p_order_id: link.orderId, p_link_id: link.linkId, p_link_url: link.url })
    return NextResponse.json({ data: { ...created, status: 'pending', link: link.url } }, { status: 201 })
  } catch (e) {
    if (e instanceof PaymentsDisabledError) return NextResponse.json({ data: { ...created, link: null, note: e.message } }, { status: 201 })
    console.error('[ttc] payment link failed:', (e as Error).message)
    return errorJson('provider_error', 'Payment link could not be created', 502)
  }
}, { writesPerMinute: 20 })
