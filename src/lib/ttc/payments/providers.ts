// Provider adapters. SAFETY: nothing here talks to a provider unless
//   (a) ttc_settings.payments_enabled = true,  (b) the key is a TEST key
// (rzp_test_ / sk_test_). Live keys are refused in code AND payment_mode is
// constrained to 'test' in the database. Secrets are read from env only and never logged.
import { createHmac, timingSafeEqual } from 'node:crypto'

export type Provider = 'razorpay' | 'stripe'
export type EventKind = 'paid' | 'failed' | 'cancelled' | 'refund' | 'ignored'

export interface NormalizedEvent {
  eventId: string
  eventType: string
  kind: EventKind
  paymentRef: string | null      // our ttc_payment.id, round-tripped in provider metadata
  providerOrderId: string | null
  providerPaymentId: string | null
  amountMinor: number | null
  currency: string | null
  refundId: string | null
  refundMinor: number | null
}

export class PaymentsDisabledError extends Error {
  constructor(reason: string) { super(`payments_disabled: ${reason}`); this.name = 'PaymentsDisabledError' }
}

function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8'); const y = Buffer.from(b, 'utf8')
  return x.length === y.length && timingSafeEqual(x, y)
}

/** Razorpay: X-Razorpay-Signature = hex HMAC-SHA256(rawBody, webhookSecret). */
export function verifyRazorpaySignature(rawBody: string, signature: string | null, secret: string): boolean {
  if (!signature || !secret) return false
  return safeEqualHex(createHmac('sha256', secret).update(rawBody).digest('hex'), signature)
}

/** Stripe: Stripe-Signature = t=<ts>,v1=<hex HMAC-SHA256(`${t}.${rawBody}`)>; 5 min tolerance. */
export function verifyStripeSignature(
  rawBody: string, header: string | null, secret: string, nowMs = Date.now(), toleranceSec = 300,
): boolean {
  if (!header || !secret) return false
  const parts = header.split(',').map((p) => p.trim().split('='))
  const t = parts.find(([k]) => k === 't')?.[1]
  const v1s = parts.filter(([k]) => k === 'v1').map(([, v]) => v ?? '')
  if (!t || !/^\d+$/.test(t) || v1s.length === 0) return false
  if (Math.abs(nowMs / 1000 - Number(t)) > toleranceSec) return false
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')
  return v1s.some((v) => safeEqualHex(expected, v))
}

type J = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

export function normalizeRazorpay(eventId: string | null, body: J): NormalizedEvent | null {
  const type = String(body.event ?? '')
  const pay: J | undefined = body.payload?.payment?.entity
  const ref: J | undefined = body.payload?.refund?.entity
  const link: J | undefined = body.payload?.payment_link?.entity
  // Razorpay sends X-Razorpay-Event-Id; fall back to a stable id from entities.
  const id = eventId ?? [type, pay?.id, ref?.id, link?.id].filter(Boolean).join(':')
  if (!id) return null
  const notes: J = pay?.notes ?? link?.notes ?? {}
  const base: NormalizedEvent = {
    eventId: id, eventType: type, kind: 'ignored', paymentRef: typeof notes.ttc_payment_id === 'string' ? notes.ttc_payment_id : null,
    providerOrderId: pay?.order_id ?? link?.order_id ?? null, providerPaymentId: pay?.id ?? null,
    amountMinor: Number.isInteger(pay?.amount) ? (pay?.amount as number) : null, currency: pay?.currency ?? null,
    refundId: null, refundMinor: null,
  }
  if (type === 'payment.captured' || type === 'payment_link.paid' || type === 'order.paid') return { ...base, kind: 'paid' }
  if (type === 'payment.failed') return { ...base, kind: 'failed' }
  if (type === 'payment_link.cancelled' || type === 'payment_link.expired') return { ...base, kind: 'cancelled' }
  if (type === 'refund.processed' && ref) {
    return { ...base, kind: 'refund', providerPaymentId: ref.payment_id ?? base.providerPaymentId, refundId: ref.id ?? null, refundMinor: ref.amount ?? null }
  }
  return base
}

export function normalizeStripe(body: J): NormalizedEvent | null {
  const id = typeof body.id === 'string' ? body.id : null
  if (!id) return null
  const type = String(body.type ?? '')
  const obj: J = body.data?.object ?? {}
  const meta: J = obj.metadata ?? {}
  const ref = typeof meta.ttc_payment_id === 'string' ? meta.ttc_payment_id : (typeof obj.client_reference_id === 'string' ? obj.client_reference_id : null)
  const base: NormalizedEvent = {
    eventId: id, eventType: type, kind: 'ignored', paymentRef: ref, providerOrderId: null,
    providerPaymentId: typeof obj.payment_intent === 'string' ? obj.payment_intent : (type.startsWith('payment_intent') ? obj.id ?? null : null),
    amountMinor: Number.isInteger(obj.amount_total) ? obj.amount_total : (Number.isInteger(obj.amount) ? obj.amount : null),
    currency: typeof obj.currency === 'string' ? obj.currency.toUpperCase() : null, refundId: null, refundMinor: null,
  }
  if (type === 'checkout.session.completed' || type === 'checkout.session.async_payment_succeeded') {
    // Only a fully paid session counts; 'unpaid' means delayed method still pending.
    return obj.payment_status === 'paid' ? { ...base, kind: 'paid', providerOrderId: obj.id ?? null } : { ...base, providerOrderId: obj.id ?? null }
  }
  if (type === 'checkout.session.async_payment_failed' || type === 'payment_intent.payment_failed') return { ...base, kind: 'failed', providerOrderId: type.startsWith('checkout') ? obj.id ?? null : null }
  if (type === 'checkout.session.expired') return { ...base, kind: 'cancelled', providerOrderId: obj.id ?? null }
  if (type === 'charge.refunded' || type === 'refund.created') {
    const r: J | undefined = type === 'refund.created' ? obj : obj.refunds?.data?.[0]
    if (r) return { ...base, kind: 'refund', providerPaymentId: r.payment_intent ?? obj.payment_intent ?? null, refundId: r.id ?? null, refundMinor: r.amount ?? null, amountMinor: null, currency: null }
  }
  return base
}

/** Keep only fields needed for audit; drop customer PII/card data before storage. */
export function redactPayload(provider: Provider, body: J): J {
  const pick = (o: J | undefined, keys: string[]) => (o ? Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]])) : undefined)
  if (provider === 'stripe') {
    return { id: body.id, type: body.type, created: body.created, object: pick(body.data?.object, ['id', 'object', 'status', 'payment_status', 'amount', 'amount_total', 'currency', 'payment_intent', 'metadata', 'client_reference_id']) }
  }
  return {
    event: body.event, created_at: body.created_at,
    payment: pick(body.payload?.payment?.entity, ['id', 'order_id', 'status', 'amount', 'currency', 'method', 'notes', 'error_code']),
    refund: pick(body.payload?.refund?.entity, ['id', 'payment_id', 'amount', 'status']),
    payment_link: pick(body.payload?.payment_link?.entity, ['id', 'status', 'amount', 'currency', 'notes']),
  }
}

export interface PaymentLinkRequest {
  paymentId: string; amountMinor: number; currency: string; description: string
  successUrl?: string; cancelUrl?: string
}
export interface PaymentLink { orderId: string | null; linkId: string; url: string }

function requireTestKey(provider: Provider): { key: string; secret?: string } {
  if (provider === 'razorpay') {
    const key = process.env.RAZORPAY_TEST_KEY_ID; const secret = process.env.RAZORPAY_TEST_KEY_SECRET
    if (!key || !secret) throw new PaymentsDisabledError('razorpay test credentials not configured')
    if (!key.startsWith('rzp_test_')) throw new PaymentsDisabledError('refusing non-test razorpay key')
    return { key, secret }
  }
  const key = process.env.STRIPE_TEST_SECRET_KEY
  if (!key) throw new PaymentsDisabledError('stripe test key not configured')
  if (!key.startsWith('sk_test_')) throw new PaymentsDisabledError('refusing non-test stripe key')
  return { key }
}

/** Server-side test-mode link creation. Caller must have checked ttc_settings.payments_enabled. */
export async function createPaymentLink(provider: Provider, req: PaymentLinkRequest, f: typeof fetch = fetch): Promise<PaymentLink> {
  const creds = requireTestKey(provider)
  if (provider === 'razorpay') {
    const res = await f('https://api.razorpay.com/v1/payment_links', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`${creds.key}:${creds.secret}`).toString('base64')}` },
      body: JSON.stringify({ amount: req.amountMinor, currency: req.currency, description: req.description.slice(0, 2000), reference_id: req.paymentId, notes: { ttc_payment_id: req.paymentId } }),
    })
    if (!res.ok) throw new Error(`razorpay_link_failed:${res.status}`)
    const j = (await res.json()) as J
    return { orderId: j.order_id ?? null, linkId: String(j.id), url: String(j.short_url) }
  }
  const form = new URLSearchParams({
    mode: 'payment', client_reference_id: req.paymentId, 'metadata[ttc_payment_id]': req.paymentId,
    'payment_intent_data[metadata][ttc_payment_id]': req.paymentId,
    'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': req.currency.toLowerCase(),
    'line_items[0][price_data][unit_amount]': String(req.amountMinor), 'line_items[0][price_data][product_data][name]': req.description.slice(0, 250),
    success_url: req.successUrl ?? 'https://example.invalid/ttc/return', cancel_url: req.cancelUrl ?? 'https://example.invalid/ttc/cancel',
  })
  const res = await f('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST', headers: { authorization: `Bearer ${creds.key}`, 'content-type': 'application/x-www-form-urlencoded', 'idempotency-key': `ttc-${req.paymentId}` }, body: form,
  })
  if (!res.ok) throw new Error(`stripe_link_failed:${res.status}`)
  const j = (await res.json()) as J
  return { orderId: String(j.id), linkId: String(j.id), url: String(j.url) }
}

export function webhookSecret(provider: Provider): string | null {
  return (provider === 'razorpay' ? process.env.RAZORPAY_TEST_WEBHOOK_SECRET : process.env.STRIPE_TEST_WEBHOOK_SECRET) ?? null
}
