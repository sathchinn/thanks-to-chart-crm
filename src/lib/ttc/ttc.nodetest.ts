import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extractUsername, normalizeUsername, normalizeWhatsapp } from './normalize.ts'
import { executeTtcAction, parseTtcActionConfig, ttcIdempotencyKey, TtcActionError } from './actions.ts'

test('extractUsername parity with TTC webhook rules', () => {
  assert.equal(extractUsername('@Chart_King'), 'Chart_King')
  assert.equal(extractUsername('my tradingview username is abc-12.'), 'abc-12')
  assert.equal(extractUsername('username: foo'), 'foo')
  assert.equal(extractUsername('https://www.tradingview.com/u/SomeUser/'), 'SomeUser')
  assert.equal(extractUsername('hello there'), null)
  assert.equal(extractUsername('a'), null)
  assert.equal(extractUsername('x'.repeat(31)), null)
})
test('normalisation', () => {
  assert.equal(normalizeUsername('@Chart_King'), 'chart_king')
  assert.equal(normalizeWhatsapp('+91 98765-43210'), '919876543210')
  assert.equal(normalizeWhatsapp('123'), null)
})
test('config validation rejects bad configs', () => {
  assert.throws(() => parseTtcActionConfig({ action: 'drop_tables', next_node_key: 'n' }), TtcActionError)
  assert.throws(() => parseTtcActionConfig({ action: 'request_trial', next_node_key: 'n' }), /username_var/)
  assert.throws(() => parseTtcActionConfig({ action: 'lookup_person' }), /next_node_key/)
  assert.throws(() => parseTtcActionConfig({ action: 'lookup_person', next_node_key: 'n', result_var: 'a b' }), /result_var/)
  assert.equal(parseTtcActionConfig({ action: 'lookup_person', next_node_key: 'n' }).result_var, 'ttc_result')
})

function db(contacts: Record<string, { account_id: string; phone: string }>, rpcResult: unknown) {
  const calls: { name: string; args: Record<string, unknown> }[] = []
  return { calls, from: () => { const q: { f: Record<string, string>; select(): typeof q; eq(c: string, v: string): typeof q; maybeSingle(): Promise<unknown> } = { f: {}, select: () => q, eq: () => q, maybeSingle: async () => null }
      q.select = () => q; q.eq = (c: string, v: string) => { q.f[c] = v; return q }
      q.maybeSingle = async () => { const c = contacts[q.f.id]; return { data: c && c.account_id === q.f.account_id ? { id: q.f.id, phone: c.phone } : null, error: null } }
      return q },
    rpc: async (name: string, args: Record<string, unknown>) => { calls.push({ name, args }); return { data: rpcResult, error: null } } }
}
const ctx = { accountId: 'A', contactId: 'c1', runId: 'run1', nodeKey: 'n1', vars: { tv: '@Foo' } }

test('request_trial calls the DB function with a stable idempotency key and maps the result', async () => {
  const d = db({ c1: { account_id: 'A', phone: '+919876543210' } }, { result: 'reserved' })
  const out = await executeTtcAction(d, ctx, { action: 'request_trial', username_var: 'tv', next_node_key: 'x' })
  assert.deepEqual(out.vars, { ttc_result: 'reserved' })
  assert.equal(d.calls[0].name, 'ttc_request_trial')
  assert.equal(d.calls[0].args.p_idempotency_key, ttcIdempotencyKey(ctx))
  assert.equal(d.calls[0].args.p_account_id, 'A')
  await executeTtcAction(d, ctx, { action: 'request_trial', username_var: 'tv', next_node_key: 'x' })
  assert.equal(d.calls[1].args.p_idempotency_key, d.calls[0].args.p_idempotency_key, 'replay uses same key')
})
test('cross-account contact is refused and never reaches the RPC', async () => {
  const d = db({ c1: { account_id: 'OTHER', phone: '+911234567890' } }, { result: 'reserved' })
  await assert.rejects(() => executeTtcAction(d, ctx, { action: 'request_trial', username_var: 'tv', next_node_key: 'x' }), /not found in account/)
  assert.equal(d.calls.length, 0)
})
test('all TTC result codes pass through as flow variables', async () => {
  for (const code of ['in_progress', 'already_used', 'username_linked_elsewhere', 'invalid_username']) {
    const d = db({ c1: { account_id: 'A', phone: '+919876543210' } }, { result: code, access_status: 'granted', end_date: '2026-02-01' })
    const out = await executeTtcAction(d, ctx, { action: 'request_trial', username_var: 'tv', next_node_key: 'x', result_var: 'r' })
    assert.equal(out.vars.r, code); assert.equal(out.vars.r_access_status, 'granted')
  }
})
