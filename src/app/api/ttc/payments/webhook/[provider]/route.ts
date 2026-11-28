import { NextResponse } from 'next/server'
import { qualifyNow } from '@/lib/ttc/pipeline'
import { supabaseAdmin } from '@/lib/flows/admin-client'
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
    // Verified payment event -> instant stage evaluation (Proposal Sent / Won). Ids are charset-checked before use in a filter.
    if (r.result === 'ok') {
      const safe = (v: string | null | undefined) => (v && /^[A-Za-z0-9_-]{1,100}$/.test(v) ? v : null)
      const ids = [safe(ev.providerPaymentId) && `provider_payment_id.eq.${safe(ev.providerPaymentId)}`, safe(ev.providerOrderId) && `provider_order_id.eq.${safe(ev.providerOrderId)}`,
        /^[0-9a-f-]{36}$/i.test(ev.paymentRef ?? '') && `id.eq.${ev.paymentRef}`].filter(Boolean).join(',')
      if (ids) {
        const { data: pay } = await supabaseAdmin().from('ttc_payment').select('account_id, person_id').eq('provider', provider).or(ids).limit(1).maybeSingle()
        if (pay?.person_id) await qualifyNow(supabaseAdmin(), pay.account_id as string, { personId: pay.person_id as string })
      }
    }
    // 200 for handled/duplicate/unmatched so providers stop retrying; 500 only if we could not persist.
    return NextResponse.json({ received: true, result: r.result })
  } catch {
    return NextResponse.json({ error: 'processing failed' }, { status: 500 })
  }
}
