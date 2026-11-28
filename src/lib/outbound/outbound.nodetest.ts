import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sendOnce, classifyFailure, intentKey, type LedgerStore, type IntentRow, type NewIntent, type IntentState } from './ledger.ts'
import { evaluateSendPolicy } from './send-policy.ts'
import { classifyOptOutText } from '../ttc/optout.ts'

function memStore(): LedgerStore & { rows: Map<string, IntentRow> } {
  const rows = new Map<string, IntentRow>()
  const byId = (id: string) => [...rows.values()].find((r) => r.id === id)!
  return {
    rows,
    async begin(i: NewIntent) {
      const ex = rows.get(i.idempotency_key)
      if (ex) return { created: false, row: ex }
      const row: IntentRow = { id: 'id' + rows.size, idempotency_key: i.idempotency_key, state: 'pending', attempts: 0, provider_message_id: null, last_error: null }
      rows.set(i.idempotency_key, row); return { created: true, row }
    },
    async markSending(id, from: IntentState[]) { const r = byId(id); if (!from.includes(r.state)) return false; r.state = 'sending'; r.attempts++; return true },
    async markSent(id, p) { const r = byId(id); r.state = 'sent'; r.provider_message_id = p },
    async markRejected(id, e) { const r = byId(id); r.state = 'rejected'; r.last_error = e },
    async markUncertain(id, e) { const r = byId(id); r.state = 'uncertain'; r.last_error = e },
  }
}
const intent: NewIntent = { idempotency_key: intentKey({ accountId: 'a', scope: 'flow_run', scopeId: 'r1', step: 'n1#0' }), account_id: 'a', conversation_id: 'c', contact_id: 'k', kind: 'session', payload: {} }
const shape = (err: unknown) => { const e = err as Error & { httpStatus?: number }; return { httpStatus: e.httpStatus ?? null, timeout: e.name === 'TimeoutError', network: e instanceof TypeError, message: e.message } }

test('accepted send is recorded; replaying the same logical send does NOT call Meta again', async () => {
  const s = memStore(); let calls = 0
  const send = async () => { calls++; return { providerMessageId: 'wamid.A' } }
  const r1 = await sendOnce(s, intent, send, shape)
  const r2 = await sendOnce(s, intent, send, shape)
  assert.equal(calls, 1); assert.equal(r1.status, 'sent'); assert.deepEqual(r2, { status: 'sent', providerMessageId: 'wamid.A', duplicate: true })
})

test('definite rejection (4xx) is retryable up to the bound, then stops', async () => {
  const s = memStore(); let calls = 0
  const send = async () => { calls++; throw Object.assign(new Error('bad param'), { httpStatus: 400 }) }
  for (let i = 0; i < 5; i++) await sendOnce(s, intent, send, shape)
  assert.equal(calls, 3)
  const last = await sendOnce(s, intent, send, shape)
  assert.equal(last.status, 'rejected'); assert.equal((last as { retryable?: boolean }).retryable, false)
})

test('timeout / network / 5xx => uncertain and is NEVER auto-resent', async () => {
  for (const err of [Object.assign(new Error('t'), { name: 'TimeoutError' }), new TypeError('fetch failed'), Object.assign(new Error('x'), { httpStatus: 503 })]) {
    const s = memStore(); let calls = 0
    const send = async () => { calls++; throw err }
    const r1 = await sendOnce(s, intent, send, shape)
    const r2 = await sendOnce(s, intent, send, shape)
    assert.equal(r1.status, 'uncertain'); assert.equal(r2.status, 'uncertain'); assert.equal(calls, 1)
  }
})

test('crash after send (row stuck in sending) => second worker does not resend', async () => {
  const s = memStore(); await s.begin(intent); await s.markSending('id0', ['pending'])
  let calls = 0
  const r = await sendOnce(s, intent, async () => { calls++; return { providerMessageId: 'x' } }, shape)
  assert.equal(r.status, 'in_flight'); assert.equal(calls, 0)
})

test('two concurrent workers: exactly one calls Meta', async () => {
  const s = memStore(); let calls = 0
  const send = async () => { calls++; await new Promise((r) => setTimeout(r, 5)); return { providerMessageId: 'w' } }
  const rs = await Promise.all([sendOnce(s, intent, send, shape), sendOnce(s, intent, send, shape)])
  assert.equal(calls, 1); assert.deepEqual(rs.map((r) => r.status).sort(), ['in_flight', 'sent'])
})

test('classifyFailure: 429 definite, 4xx definite, unknown uncertain', () => {
  assert.equal(classifyFailure({ httpStatus: 429 }), 'rejected')
  assert.equal(classifyFailure({ httpStatus: 131047 as unknown as number }), 'uncertain')
  assert.equal(classifyFailure({}), 'uncertain')
})

test('intent key is stable and has no retry counter', () => {
  assert.equal(intentKey({ accountId: 'a', scope: 'flow_run', scopeId: 'r', step: 'n' }), 'a:flow_run:r:n:0')
})

test('send policy: 24h window, template allowed outside, opt-out blocks everything', () => {
  const now = Date.parse('2026-01-02T12:00:00Z')
  const inside = '2026-01-02T00:00:00Z', outside = '2026-01-01T11:00:00Z'
  assert.deepEqual(evaluateSendPolicy({ kind: 'session', lastInboundAt: inside, optedOut: false, now }), { allowed: true })
  assert.deepEqual(evaluateSendPolicy({ kind: 'session', lastInboundAt: outside, optedOut: false, now }), { allowed: false, reason: 'outside_24h_window' })
  assert.deepEqual(evaluateSendPolicy({ kind: 'session', lastInboundAt: null, optedOut: false, now }), { allowed: false, reason: 'outside_24h_window' })
  assert.deepEqual(evaluateSendPolicy({ kind: 'template', lastInboundAt: outside, optedOut: false, templateApproved: true, now }), { allowed: true })
  assert.deepEqual(evaluateSendPolicy({ kind: 'template', lastInboundAt: outside, optedOut: false, templateApproved: false, now }), { allowed: false, reason: 'template_not_approved' })
  for (const kind of ['session', 'template'] as const)
    assert.deepEqual(evaluateSendPolicy({ kind, lastInboundAt: inside, optedOut: true, templateApproved: true, now }), { allowed: false, reason: 'opted_out' })
  assert.deepEqual(evaluateSendPolicy({ kind: 'session', lastInboundAt: inside, optedOut: true, isOptOutConfirmation: true, now }), { allowed: true })
})

test('opt-out keyword classification is whole-message only', () => {
  for (const t of ['STOP', ' stop ', 'Unsubscribe', 'opt out', 'Stop.']) assert.equal(classifyOptOutText(t), 'stop')
  for (const t of ['START', 'subscribe']) assert.equal(classifyOptOutText(t), 'start')
  for (const t of ["please don't stop the trial", 'stop sending me tradingview tips please thanks a lot', '', null, 'hello']) assert.equal(classifyOptOutText(t as unknown as string), null)
})
