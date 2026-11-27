import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  dispatchOutbound,
  SendBlockedError,
  SendInFlightError,
  SendRejectedError,
  SendUncertainError,
  type OutboundMessage,
  type OutboundRequest,
  type TransportDeps,
} from './transport-core.ts'
import type { IntentRow, LedgerStore } from './ledger.ts'

const NOW = Date.parse('2026-01-10T12:00:00Z')
const OPEN = new Date(NOW - 3600_000).toISOString()
const CLOSED = new Date(NOW - 25 * 3600_000).toISOString()

function memoryStore(): LedgerStore & { rows: Map<string, IntentRow> } {
  const rows = new Map<string, IntentRow>()
  const byId = (id: string) => [...rows.values()].find((r) => r.id === id)!
  return {
    rows,
    async begin(i) {
      const found = rows.get(i.idempotency_key)
      if (found) return { created: false, row: { ...found } }
      const row: IntentRow = { id: String(rows.size), idempotency_key: i.idempotency_key, state: 'pending', attempts: 0, provider_message_id: null, last_error: null, payload: i.payload }
      rows.set(i.idempotency_key, row)
      return { created: true, row: { ...row } }
    },
    async markSending(id, from) {
      const r = byId(id)
      if (!from.includes(r.state)) return false
      r.state = 'sending'
      r.attempts++
      return true
    },
    async markSent(id, m) { Object.assign(byId(id), { state: 'sent', provider_message_id: m }) },
    async markRejected(id, e) { Object.assign(byId(id), { state: 'rejected', last_error: e }) },
    async markUncertain(id, e) { Object.assign(byId(id), { state: 'uncertain', last_error: e }) },
  }
}

function setup(over: Partial<TransportDeps> = {}) {
  const sent: { to: string; message: OutboundMessage }[] = []
  const deps: TransportDeps = {
    store: memoryStore(),
    isOptedOut: async () => false,
    lastInboundAt: async () => OPEN,
    deliver: async (to, message) => { sent.push({ to, message }); return `wamid.${sent.length}` },
    isRecipientNotAllowed: (m) => m.includes('not in allowed list'),
    now: () => NOW,
    ...over,
  }
  return { deps, sent }
}

const MESSAGES: OutboundMessage[] = [
  { type: 'text', text: 'hi' },
  { type: 'media', kind: 'image', link: 'https://x/i.png' },
  { type: 'media', kind: 'video', link: 'https://x/v.mp4' },
  { type: 'media', kind: 'document', link: 'https://x/d.pdf', filename: 'd.pdf' },
  { type: 'buttons', bodyText: 'b', buttons: [{ id: '1', title: 'One' }] },
  { type: 'list', bodyText: 'l', buttonLabel: 'Pick', sections: [{ rows: [{ id: '1', title: 'One' }] }] },
  { type: 'template', templateName: 't', template: { status: 'APPROVED' } as never },
  { type: 'reaction', targetMessageId: 'm', emoji: '👍' },
]
const SCOPES = ['flow_run', 'automation_exec', 'ai_reply', 'manual', 'broadcast_recipient', 'reaction'] as const

const request = (message: OutboundMessage, over: Partial<OutboundRequest> = {}): OutboundRequest => ({
  accountId: 'a', contactId: 'c', conversationId: 'v',
  idempotency: { scope: 'manual', scopeId: 's', step: '1' },
  recipients: ['911'], message, ...over,
})
const blocked = (reason: string) => (e: unknown) => e instanceof SendBlockedError && e.reason === reason

test('every message type is delivered unchanged and recorded', async () => {
  for (const message of MESSAGES) {
    const { deps, sent } = setup()
    await dispatchOutbound(deps, request(message))
    assert.deepEqual(sent[0].message, message)
  }
})

test('STOP blocks every message type from every send path', async () => {
  const { deps, sent } = setup({ isOptedOut: async () => true })
  for (const scope of SCOPES) {
    for (const message of MESSAGES) {
      await assert.rejects(dispatchOutbound(deps, request(message, { idempotency: { scope, scopeId: message.type, step: scope } })), blocked('opted_out'))
    }
  }
  assert.equal(sent.length, 0)
})

test('outside 24h only approved templates are sent', async () => {
  for (const message of MESSAGES) {
    const { deps, sent } = setup({ lastInboundAt: async () => CLOSED })
    const run = dispatchOutbound(deps, request(message))
    if (message.type === 'template') await run
    else await assert.rejects(run, blocked('outside_24h_window'))
    assert.equal(sent.length, message.type === 'template' ? 1 : 0)
  }
})

test('free-form send without a conversation is blocked', async () => {
  const { deps } = setup()
  await assert.rejects(dispatchOutbound(deps, request(MESSAGES[0], { conversationId: null })), blocked('outside_24h_window'))
})

test('templates fail closed when unapproved or not synced', async () => {
  for (const template of [undefined, { status: 'PENDING' }, { status: 'PAUSED' }]) {
    const { deps, sent } = setup()
    await assert.rejects(dispatchOutbound(deps, request({ type: 'template', templateName: 't', template: template as never })), blocked('template_not_approved'))
    assert.equal(sent.length, 0)
  }
})

test('a replay does not resend, even after the window closed or STOP', async () => {
  let optedOut = false
  const { deps, sent } = setup({ isOptedOut: async () => optedOut })
  const first = await dispatchOutbound(deps, request(MESSAGES[0]))
  optedOut = true
  const again = await dispatchOutbound(deps, request(MESSAGES[0]))
  assert.deepEqual([again.messageId, again.duplicate, again.to, sent.length], [first.messageId, true, null, 1])
})

test('a timeout is uncertain and never auto-resent', async () => {
  let calls = 0
  const { deps } = setup({ deliver: async () => { calls++; throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }) } })
  for (let i = 0; i < 3; i++) await assert.rejects(dispatchOutbound(deps, request(MESSAGES[0])), SendUncertainError)
  assert.equal(calls, 1)
})

test('concurrent calls send once; the loser sees in-flight', async () => {
  const { deps, sent } = setup()
  const results = await Promise.allSettled([dispatchOutbound(deps, request(MESSAGES[0])), dispatchOutbound(deps, request(MESSAGES[0]))])
  assert.equal(sent.length, 1)
  assert.ok(results.some((r) => r.status === 'rejected' && r.reason instanceof SendInFlightError))
})

test('definite rejection retries are bounded', async () => {
  let calls = 0
  const { deps } = setup({ deliver: async () => { calls++; throw Object.assign(new Error('bad request'), { httpStatus: 400 }) } })
  for (let i = 0; i < 5; i++) await assert.rejects(dispatchOutbound(deps, request(MESSAGES[0])), SendRejectedError)
  assert.equal(calls, 3)
})

test('phone variants are tried only for "not in allowed list"', async () => {
  const tried: string[] = []
  const { deps } = setup({ deliver: async (to) => { tried.push(to); if (to === 'a1') throw Object.assign(new Error('not in allowed list'), { httpStatus: 400 }); return 'wamid.ok' } })
  const result = await dispatchOutbound(deps, request(MESSAGES[0], { recipients: ['a1', 'a2'] }))
  assert.deepEqual([tried, result.to], [['a1', 'a2'], 'a2'])
})

test('strict keys reject different content; non-strict replay', async () => {
  for (const strictContent of [true, false]) {
    const { deps, sent } = setup()
    const idempotency = { scope: 'manual' as const, scopeId: 's', step: 'k', strictContent }
    await dispatchOutbound(deps, request({ type: 'text', text: 'one' }, { idempotency }))
    const second = dispatchOutbound(deps, request({ type: 'text', text: 'two' }, { idempotency }))
    if (strictContent) await assert.rejects(second, blocked('idempotency_key_reused'))
    else assert.equal((await second).duplicate, true)
    assert.equal(sent.length, 1)
  }
})

test('a failed policy lookup sends nothing and stays retryable', async () => {
  let fail = true
  const { deps, sent } = setup({ isOptedOut: async () => { if (fail) throw new Error('db down'); return false } })
  await assert.rejects(dispatchOutbound(deps, request(MESSAGES[0])), /db down/)
  assert.equal(sent.length, 0)
  fail = false
  await dispatchOutbound(deps, request(MESSAGES[0]))
  assert.equal(sent.length, 1)
})
