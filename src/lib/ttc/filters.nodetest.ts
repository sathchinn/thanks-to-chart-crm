import test from 'node:test'
import assert from 'node:assert/strict'
import { buildExpr, parseFilter, ruleExpr, type FieldMap } from './filters.ts'

const F: FieldMap = {
  status: { type: 'enum', col: 'access_status', values: ['active', 'expired'] },
  product: { type: 'text', col: 'product' },
  expires_at: { type: 'date', col: 'expires_at' },
  amount: { type: 'number', col: 'amount_minor' },
}
const now = new Date('2026-01-01T00:00:00Z')
const people = async () => ['11111111-1111-1111-1111-111111111111']

test('example: Active AND expiring within 3 days AND product AND location', async () => {
  const g = parseFilter(JSON.stringify({ op: 'and', rules: [
    { field: 'status', op: 'eq', value: 'active' },
    { field: 'expires_at', op: 'within_days', value: 3 },
    { field: 'product', op: 'eq', value: 'TTC Crude Oil' },
    { field: 'person.custom.location', op: 'eq', value: 'Chennai' },
  ] }), F)!
  const e = await buildExpr(g, F, people)
  assert.match(e, /^and\(access_status\.eq\."active",and\(expires_at\.gte\./)
  assert.match(e, /product\.eq\."TTC Crude Oil"/)
  assert.match(e, /person_id\.in\.\(11111111-/)
})
test('nested OR groups compile', async () => {
  const g = parseFilter(JSON.stringify({ op: 'or', rules: [{ field: 'status', op: 'eq', value: 'expired' }, { op: 'and', rules: [{ field: 'amount', op: 'gt', value: 100 }, { field: 'amount', op: 'lt', value: 500 }] }] }), F)!
  assert.equal(await buildExpr(g, F, people), 'or(access_status.eq."expired",and(amount_minor.gt.100,amount_minor.lt.500))')
})
test('values are quoted and escaped (no injection)', () => {
  const e = ruleExpr(F.product!, 'product', { field: 'product', op: 'eq', value: 'a",status.eq.x),(' })
  assert.equal(e, 'product.eq."a\\",status.eq.x),("')
})
test('rejects unknown fields, bad ops, bad enum, oversize/deep trees', () => {
  assert.throws(() => parseFilter('{"field":"secret","op":"eq","value":"x"}', F))
  assert.throws(() => ruleExpr(F.status!, 'x', { field: 'status', op: 'contains', value: 'a' }))
  assert.throws(() => ruleExpr(F.status!, 'x', { field: 'status', op: 'eq', value: 'nope' }))
  assert.throws(() => parseFilter('not json', F))
  let deep: unknown = { field: 'status', op: 'eq', value: 'active' }
  for (let i = 0; i < 6; i++) deep = { op: 'and', rules: [deep] }
  assert.throws(() => parseFilter(JSON.stringify(deep), F))
})
test('within_days and between', () => {
  assert.equal(ruleExpr(F.expires_at!, 'expires_at', { field: 'expires_at', op: 'within_days', value: 3 }, now),
    'and(expires_at.gte."2026-01-01T00:00:00.000Z",expires_at.lte."2026-01-04T00:00:00.000Z")')
  assert.equal(ruleExpr(F.amount!, 'a', { field: 'amount', op: 'between', value: [1, 5] }), 'and(a.gte.1,a.lte.5)')
})
