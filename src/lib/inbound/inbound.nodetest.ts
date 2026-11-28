import { test } from 'node:test'
import assert from 'node:assert/strict'
import { splitWebhookPayload, buildProcessingBody } from './split-payload.ts'
import { computeBackoffMs, safeErrorSummary } from './backoff.ts'
import { drainInbound, type ClaimedEvent } from './worker.ts'

const payload = {
  entry: [{ id: 'WABA1', changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp', metadata: { phone_number_id: 'PN1', display_phone_number: '1' },
    contacts: [{ wa_id: '911', profile: { name: 'A' } }, { wa_id: '922', profile: { name: 'B' } }],
    messages: [{ id: 'wamid.1', from: '911', type: 'text', text: { body: 'hi' } },
               { id: 'wamid.2', from: '922', type: 'text', text: { body: 'yo' } }],
    statuses: [{ id: 'wamid.9', status: 'delivered', timestamp: '1', recipient_id: '911' },
               { id: 'wamid.9', status: 'read', timestamp: '2', recipient_id: '911' }],
  } }, { field: 'message_template_status_update', value: { event: 'APPROVED', message_template_id: 7 } }] }],
}

test('multi message/status/template payload splits into 5 events, contacts matched per message', () => {
  const ev = splitWebhookPayload(payload)
  assert.equal(ev.length, 5)
  assert.deepEqual(ev.map((e) => e.kind).sort(), ['message', 'message', 'status', 'status', 'template'])
  const m2 = ev.find((e) => e.event_key === 'msg:wamid.2')!
  assert.equal((m2.payload.contact as { wa_id: string }).wa_id, '922')
  assert.equal(new Set(ev.map((e) => e.event_key)).size, 5)
})

test('status-only payload is preserved (not discarded)', () => {
  const ev = splitWebhookPayload({ entry: [{ id: 'W', changes: [{ field: 'messages', value: { metadata: { phone_number_id: 'P' },
    statuses: [{ id: 'x', status: 'failed', timestamp: '5' }] } }] }] })
  assert.equal(ev.length, 1); assert.equal(ev[0].kind, 'status')
})

test('same payload twice yields identical keys (dedupe by DB unique key)', () => {
  const a = splitWebhookPayload(payload).map((e) => e.event_key)
  const b = splitWebhookPayload(JSON.parse(JSON.stringify(payload))).map((e) => e.event_key)
  assert.deepEqual(a, b)
})

test('garbage payloads yield no events and do not throw', () => {
  for (const g of [null, 1, 'x', {}, { entry: 'x' }, { entry: [null, { changes: 3 }] }]) {
    assert.deepEqual(splitWebhookPayload(g), [])
  }
})

type BodyValue = { messages: { id: string }[]; contacts: { wa_id: string }[]; metadata: { phone_number_id: string }; statuses: unknown[] }
type Body = { entry: { changes: { value: BodyValue }[] }[] }

test('buildProcessingBody rebuilds a single-item body the processor understands', () => {
  const ev = splitWebhookPayload(payload).find((e) => e.event_key === 'msg:wamid.1')!
  const body = buildProcessingBody(ev) as unknown as Body
  const v = body.entry[0].changes[0].value
  assert.equal(v.messages.length, 1); assert.equal(v.messages[0].id, 'wamid.1')
  assert.equal(v.contacts[0].wa_id, '911'); assert.equal(v.metadata.phone_number_id, 'PN1')
  const st = buildProcessingBody(splitWebhookPayload(payload).find((e) => e.kind === 'status')!) as unknown as Body
  assert.equal(st.entry[0].changes[0].value.statuses.length, 1)
  assert.equal(st.entry[0].changes[0].value.messages, undefined)
})

test('backoff grows exponentially, is capped, jitter bounded', () => {
  const mid = () => 0.5
  assert.equal(computeBackoffMs(1, {}, mid), 5000)
  assert.equal(computeBackoffMs(2, {}, mid), 10000)
  assert.equal(computeBackoffMs(30, {}, mid), 15 * 60_000)
  assert.ok(computeBackoffMs(3, {}, () => 0) >= 16000 && computeBackoffMs(3, {}, () => 1) <= 24000)
})

test('error summary redacts tokens and phone numbers', () => {
  const s = safeErrorSummary(new Error('Bearer abc.def-123 failed for 919876543210 access_token=EAAB1234567890123456789012'))
  assert.ok(!s.includes('abc.def') && !s.includes('919876543210') && !s.includes('EAAB1234'))
})

// ---- in-memory fake of the claim RPC + table, mirroring SQL semantics ----
interface Row { id: string; status: string; attempts: number; claimed_until: number; next_attempt_at: number; [k: string]: unknown }
interface Filter {
  patch: Record<string, unknown>; conds: [string, unknown][]
  update(p: Record<string, unknown>): Filter; eq(c: string, v: unknown): Filter
  select(): Promise<{ data: { id: string }[]; error: null }>
}
function fakeDb(rows: Row[]) {
  let now = 1_000_000
  const api = {
    clock: () => now, advance(ms: number) { now += ms }, rows,
    rpc: async (_n: string, a: { p_max_attempts: number; p_limit: number; p_lease_seconds: number }) => {
      for (const r of rows) if (r.status === 'running' && r.claimed_until < now && r.attempts >= a.p_max_attempts) r.status = 'dead'
      const picked = rows.filter((r) => (r.status === 'pending' && r.next_attempt_at <= now) ||
        (r.status === 'running' && r.claimed_until < now && r.attempts < a.p_max_attempts)).slice(0, a.p_limit)
      for (const r of picked) { r.status = 'running'; r.attempts++; r.claim_token = `t${r.attempts}-${r.id}`; r.claimed_until = now + a.p_lease_seconds * 1000 }
      return { data: picked.map((r) => ({ ...r })), error: null }
    },
    from: () => {
      const f: Filter = {
        patch: {}, conds: [],
        update(p) { f.patch = p; return f },
        eq(c, v) { f.conds.push([c, v]); return f },
        async select() {
        const hit = rows.filter((r) => f.conds.every(([c, v]) => r[c] === v))
        for (const r of hit) Object.assign(r, f.patch, f.patch.next_attempt_at ? { next_attempt_at: Date.parse(String(f.patch.next_attempt_at)) } : {})
        return { data: hit.map((r) => ({ id: r.id })), error: null }
        },
      }
      return f
    },
  }
  return api
}
const row = (id: string, extra = {}) => ({ id, event_key: 'k' + id, kind: 'message', payload: {}, status: 'pending', attempts: 0, next_attempt_at: 0, claim_token: null, claimed_until: 0, ...extra })

test('worker: success marks done; failure retries with backoff; exhaustion dead-letters', async () => {
  const db = fakeDb([row('1'), row('2')])
  const r1 = await drainInbound(db, async (e: ClaimedEvent) => { if (e.id === '2') throw new Error('boom') }, { now: db.clock, random: () => 0.5, maxAttempts: 2 })
  assert.deepEqual([r1.claimed, r1.done, r1.retried, r1.dead], [2, 1, 1, 0])
  assert.equal(db.rows[1].status, 'pending')
  assert.ok(db.rows[1].next_attempt_at > db.clock())
  const none = await drainInbound(db, async () => {}, { now: db.clock })
  assert.equal(none.claimed, 0, 'not due yet: backoff respected')
  db.advance(60_000)
  const r2 = await drainInbound(db, async () => { throw new Error('boom again') }, { now: db.clock, maxAttempts: 2 })
  assert.equal(r2.dead, 1); assert.equal(db.rows[1].status, 'dead')
})

test('worker: two concurrent workers never process the same event', async () => {
  const db = fakeDb([row('1'), row('2'), row('3')])
  const seen: string[] = []
  const proc = async (e: ClaimedEvent) => { seen.push(e.id) }
  await Promise.all([drainInbound(db, proc, { now: db.clock }), drainInbound(db, proc, { now: db.clock })])
  assert.deepEqual(seen.sort(), ['1', '2', '3'])
})

test('worker: crashed worker lease expires and event is recovered; stale worker cannot overwrite', async () => {
  const db = fakeDb([row('1')])
  const [claimed] = (await db.rpc('claim_inbound_events', { p_limit: 5, p_lease_seconds: 10, p_max_attempts: 5 })).data
  db.advance(11_000) // worker A crashed; lease expired
  const rec = await drainInbound(db, async () => {}, { now: db.clock })
  assert.equal(rec.done, 1)
  // worker A wakes up late and tries to mark failed with its old token
  const late = db.from().update({ status: 'pending' }).eq('id', '1').eq('claim_token', claimed.claim_token).eq('status', 'running')
  assert.equal((await late.select()).data.length, 0)
  assert.equal(db.rows[0].status, 'done')
})
