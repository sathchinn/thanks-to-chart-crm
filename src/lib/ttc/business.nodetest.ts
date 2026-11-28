import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  verifyRazorpaySignature, verifyStripeSignature, normalizeRazorpay, normalizeStripe, redactPayload,
  createPaymentLink, PaymentsDisabledError,
} from './payments/providers.ts'
import { dispatchOutboxRow, renderBody, type NotifyConfig, type NotifyDeps, type OutboxRow, type SendBase } from './notify-core.ts'
import { SendBlockedError, SendUncertainError } from '../outbound/transport-core.ts'
import { httpStatusFor } from './status.ts'
import { oneOf, int, dateOnly, uuid, ValidationError, stripControl } from './validate.ts'

const hmac = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest('hex')

test('razorpay signature: valid, tampered, missing, wrong secret', () => {
  const body = '{"event":"payment.captured"}'
  assert.equal(verifyRazorpaySignature(body, hmac('s', body), 's'), true)
  assert.equal(verifyRazorpaySignature(body + ' ', hmac('s', body), 's'), false)
  assert.equal(verifyRazorpaySignature(body, null, 's'), false)
  assert.equal(verifyRazorpaySignature(body, hmac('x', body), 's'), false)
  assert.equal(verifyRazorpaySignature(body, hmac('s', body), ''), false)
})

test('stripe signature: valid, replay outside tolerance, tampered, multiple v1', () => {
  const body = '{"id":"evt_1"}'; const t = 1_700_000_000
  const sig = hmac('whsec', `${t}.${body}`)
  const now = t * 1000
  assert.equal(verifyStripeSignature(body, `t=${t},v1=${sig}`, 'whsec', now), true)
  assert.equal(verifyStripeSignature(body, `t=${t},v1=bad,v1=${sig}`, 'whsec', now), true)
  assert.equal(verifyStripeSignature(body, `t=${t},v1=${sig}`, 'whsec', now + 10 * 60_000), false)
  assert.equal(verifyStripeSignature(body + 'x', `t=${t},v1=${sig}`, 'whsec', now), false)
  assert.equal(verifyStripeSignature(body, 'garbage', 'whsec', now), false)
})

test('razorpay events normalise; only captured/paid mean paid', () => {
  const cap = normalizeRazorpay('evt1', { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1', amount: 5000, currency: 'INR', notes: { ttc_payment_id: 'abc' } } } } })!
  assert.equal(cap.kind, 'paid'); assert.equal(cap.amountMinor, 5000); assert.equal(cap.paymentRef, 'abc')
  assert.equal(normalizeRazorpay('e2', { event: 'payment.authorized', payload: { payment: { entity: { id: 'p' } } } })!.kind, 'ignored')
  assert.equal(normalizeRazorpay('e3', { event: 'payment.failed', payload: { payment: { entity: { id: 'p' } } } })!.kind, 'failed')
  const rf = normalizeRazorpay('e4', { event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_1', payment_id: 'pay_1', amount: 100 } } } })!
  assert.equal(rf.kind, 'refund'); assert.equal(rf.refundId, 'rfnd_1'); assert.equal(rf.providerPaymentId, 'pay_1')
})

test('stripe: unpaid completed checkout is NOT paid; browser success is irrelevant', () => {
  const mk = (ps: string) => normalizeStripe({ id: 'evt', type: 'checkout.session.completed', data: { object: { id: 'cs_1', payment_status: ps, amount_total: 900, currency: 'usd', payment_intent: 'pi_1', metadata: { ttc_payment_id: 'p1' } } } })!
  assert.equal(mk('paid').kind, 'paid'); assert.equal(mk('paid').currency, 'USD')
  assert.equal(mk('unpaid').kind, 'ignored')
  assert.equal(normalizeStripe({ type: 'x' }), null)
})

test('redaction drops customer/card fields', () => {
  const r = redactPayload('razorpay', { event: 'payment.captured', payload: { payment: { entity: { id: 'p', email: 'a@b.c', contact: '+91', card: { last4: '1111' }, amount: 1 } } } })
  assert.deepEqual(Object.keys((r as { payment: Record<string, unknown> }).payment).sort(), ['amount', 'id'])
  const s = redactPayload('stripe', { id: 'e', type: 't', data: { object: { id: 'o', customer_details: { email: 'x' }, amount: 1 } } })
  assert.equal(JSON.stringify(s).includes('customer_details'), false)
})

test('live keys and missing credentials are refused; no network call is made', async () => {
  const f = (async () => { throw new Error('network must not be called') }) as unknown as typeof fetch
  const req = { paymentId: 'p', amountMinor: 100, currency: 'INR', description: 'd' }
  delete process.env.RAZORPAY_TEST_KEY_ID; delete process.env.STRIPE_TEST_SECRET_KEY
  await assert.rejects(createPaymentLink('razorpay', req, f), PaymentsDisabledError)
  process.env.RAZORPAY_TEST_KEY_ID = 'rzp_live_x'; process.env.RAZORPAY_TEST_KEY_SECRET = 's'
  await assert.rejects(createPaymentLink('razorpay', req, f), /non-test/)
  process.env.STRIPE_TEST_SECRET_KEY = 'sk_live_x'
  await assert.rejects(createPaymentLink('stripe', req, f), /non-test/)
  delete process.env.RAZORPAY_TEST_KEY_ID; delete process.env.RAZORPAY_TEST_KEY_SECRET; delete process.env.STRIPE_TEST_SECRET_KEY
})

const row = (o: Partial<OutboxRow> = {}): OutboxRow => ({ id: 'o1', account_id: 'a', event_type: 'trial_approved', contact_id: 'c', subject_type: 'trial', subject_id: 't', payload: { name: 'Sam' }, idempotency_key: 'k', attempts: 0, ...o })
const deps = (over: Partial<NotifyDeps> & { cfg?: Partial<NotifyConfig> | null } = {}) => {
  const calls: [string, SendBase & { text?: string; params?: string[] }][] = []
  const d: NotifyDeps = {
    loadConfig: async () => over.cfg === undefined ? { enabled: true, template_name: null, language: 'en', body_text: 'Hi {{name}}', param_keys: [] } : over.cfg,
    resolveConversation: async () => ({ conversationId: 'cv', ownerUserId: 'u' }),
    sendText: async (a) => { calls.push(['text', a]) }, sendTemplate: async (a) => { calls.push(['tpl', a]) }, ...over,
  } as NotifyDeps
  return { d, calls }
}

test('outbox: renders text, uses ttc_event idempotency scope, templates use param_keys order', async () => {
  const t = deps(); assert.deepEqual(await dispatchOutboxRow(row(), t.d), { state: 'sent' })
  assert.equal(t.calls[0][1].text, 'Hi Sam'); assert.equal(t.calls[0][1].idempotency.scope, 'ttc_event'); assert.equal(t.calls[0][1].idempotency.scopeId, 'o1')
  const p = deps({ cfg: { enabled: true, template_name: 'trial_ok', language: 'en', body_text: null, param_keys: ['name', 'missing'] } })
  await dispatchOutboxRow(row(), p.d); assert.deepEqual(p.calls[0][1].params, ['Sam', ''])
})
test('outbox: unconfigured / no contact / blocked are skipped; uncertain is failed; other errors retry', async () => {
  assert.equal((await dispatchOutboxRow(row(), deps({ cfg: null }).d)).state, 'skipped')
  assert.equal((await dispatchOutboxRow(row(), deps({ cfg: { enabled: false } }).d)).state, 'skipped')
  assert.equal((await dispatchOutboxRow(row({ contact_id: null }), deps().d)).state, 'skipped')
  assert.equal((await dispatchOutboxRow(row(), deps({ sendText: async () => { throw new SendBlockedError('opted_out') } }).d)).state, 'skipped')
  assert.equal((await dispatchOutboxRow(row(), deps({ sendText: async () => { throw new SendUncertainError('x') } }).d)).state, 'failed')
  assert.equal((await dispatchOutboxRow(row(), deps({ sendText: async () => { throw new Error('boom') } }).d)).state, 'retry')
})
test('renderBody leaves unknown keys empty', () => assert.equal(renderBody('a {{x}} b {{ y }}', { y: '1' }), 'a  b 1'))

test('result-code → HTTP mapping', () => {
  assert.equal(httpStatusFor('ok'), 200); assert.equal(httpStatusFor('slot_taken'), 409); assert.equal(httpStatusFor('not_found'), 404)
  assert.equal(httpStatusFor('outside_hours'), 422); assert.equal(httpStatusFor('something_new'), 422)
})
test('validators reject bad input and strip control chars', () => {
  assert.throws(() => uuid('nope', 'id'), ValidationError); assert.throws(() => oneOf('x', 'k', ['a'] as const), ValidationError)
  assert.throws(() => int('1.5', 'n', 0, 5), ValidationError); assert.throws(() => dateOnly('2025-13-40', 'd'), ValidationError)
  assert.equal(stripControl('a\u0000b\nc'), 'ab\nc')
})
