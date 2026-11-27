import { NextResponse } from 'next/server'
import { checkRateLimit, getClientIp } from '@/lib/rate-limit'
import { rpc } from '@/lib/ttc/rpc'
import { normalizeRazorpay, normalizeStripe, redactPayload, verifyRazorpaySignature, verifyStripeSignature, webhookSecret, type NormalizedEvent, type Provider } from '@/lib/ttc/payments/providers'

export const runtime = 'nodejs'

// Public endpoint. Authenticity = provider signature over the RAW body. Anything else is rejected
// before parsing. Processing is idempotent on (provider, event id) inside SQL.
export async function POST(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params
  if (provider !== 'razorpay' && provider !== 'stripe') return NextResponse.json({ error: 'unknown provider' }, { status: 404 })
  if (!checkRateLimit(`ttcwh:${provider}:${getClientIp(req)}`, { limit: 300, windowMs: 60_000 }).success) return NextResponse.json({ error: 'rate limited' }, { status: 429 })
  const secret = webhookSecret(provider as Provider)
  if (!secret) return NextResponse.json({ error: 'webhook not configured' }, { status: 503 })
  const raw = await req.text()
  if (raw.length > 512_000) return NextResponse.json({ error: 'payload too large' }, { status: 413 })
  const valid = provider === 'razorpay'
    ? verifyRazorpaySignature(raw, req.headers.get('x-razorpay-signature'), secret)
    : verifyStripeSignature(raw, req.headers.get('stripe-signature'), secret)
  if (!valid) return NextResponse.json({ error: 'invalid signature' }, { status: 401 })

  let body: Record<string, unknown>
  try { body = JSON.parse(raw) } catch { return NextResponse.json({ error: 'invalid json' }, { status: 400 }) }
  const ev: NormalizedEvent | null = provider === 'razorpay' ? normalizeRazorpay(req.headers.get('x-razorpay-event-id'), body) : normalizeStripe(body)
  if (!ev) return NextResponse.json({ error: 'unrecognised event' }, { status: 400 })
  try {
    const r = await rpc('ttc_payment_apply_event', { p_provider: provider, p_event_id: ev.eventId, p_event_type: ev.eventType, p_kind: ev.kind,
      p_payment_ref: /^[0-9a-f-]{36}$/i.test(ev.paymentRef ?? '') ? ev.paymentRef : null, p_provider_order_id: ev.providerOrderId, p_provider_payment_id: ev.providerPaymentId,
      p_amount_minor: ev.amountMinor, p_currency: ev.currency, p_refund_id: ev.refundId, p_refund_minor: ev.refundMinor, p_payload: redactPayload(provider as Provider, body) })
    // 200 for handled/duplicate/unmatched so providers stop retrying; 500 only if we could not persist.
    return NextResponse.json({ received: true, result: r.result })
  } catch {
    return NextResponse.json({ error: 'processing failed' }, { status: 500 })
  }
}
