import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeWpPhone, parseWpPayload, syncIdempotencyKey, toMinor } from './wp-sync.ts'
import { ValidationError } from './validate.ts'

const base = { wp_booking_id: '123', version: 5, event: 'created', program_id: '7', program_title: 'Free Online Training', starts_at: '2026-12-05T10:00:00+05:30',
  customer_name: 'Asha', customer_email: 'a@x.com', customer_phone: '98765 43210', amount: 0, status: 'confirmed', payment_status: 'unpaid' }

test('phone: keeps country codes, defaults bare Indian mobiles, refuses ambiguous numbers', () => {
  assert.equal(normalizeWpPhone('+91 98765-43210'), '919876543210')
  assert.equal(normalizeWpPhone('0091 9876543210'), '919876543210')
  assert.equal(normalizeWpPhone('9876543210'), '919876543210')
  assert.equal(normalizeWpPhone('+44 7911 123456'), '447911123456')
  assert.equal(normalizeWpPhone('+1 (415) 555-0123'), '14155550123')
  assert.equal(normalizeWpPhone('4155550123'), null)   // US national number: never guess
  assert.equal(normalizeWpPhone('12345'), null)
  assert.equal(normalizeWpPhone('abc'), null)
  assert.equal(normalizeWpPhone(null), null)
})
test('payload: free booking maps to payment_status=free, amounts to minor units', () => {
  const p = parseWpPayload({ ...base, mrp: 999.5 })
  assert.equal(p.payment_status, 'free'); assert.equal(p.mrp_minor, 99950); assert.equal(p.phone_digits, '919876543210')
  assert.equal(p.starts_at, '2026-12-05T04:30:00.000Z')
  assert.equal(toMinor('49', 'x'), 4900)
})
test('payment is never inferred as paid', () => {
  const p = parseWpPayload({ ...base, amount: 499, payment_status: 'pending' })
  assert.equal(p.payment_status, 'pending')
})
test('payload: invalid input rejected', () => {
  for (const bad of [{ status: 'paid' }, { payment_status: 'bogus' }, { starts_at: 'nope' }, { wp_booking_id: 'a b' }, { amount: -1 }, { currency: 'rupee' }, { wp_booking_id: '' }])
    assert.throws(() => parseWpPayload({ ...base, ...bad }), ValidationError)
})
test('idempotency key is stable per event+version and differs across versions', () => {
  const a = parseWpPayload(base), b = parseWpPayload(base), c = parseWpPayload({ ...base, version: 6 })
  assert.equal(syncIdempotencyKey(a), syncIdempotencyKey(b)); assert.notEqual(syncIdempotencyKey(a), syncIdempotencyKey(c))
})
test('unmatchable phone yields null digits (booking kept, flagged by DB)', () => {
  assert.equal(parseWpPayload({ ...base, customer_phone: '12345' }).phone_digits, null)
})
