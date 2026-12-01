import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const sql = readFileSync(new URL('../../../supabase/migrations/068_ttc_wordpress_booking_sync.sql', import.meta.url), 'utf8')
test('068 is additive: no destructive statements', () => {
  assert.doesNotMatch(sql, /\bDROP\s+(TABLE|COLUMN|SCHEMA)\b/i); assert.doesNotMatch(sql, /\bTRUNCATE\b/i); assert.doesNotMatch(sql, /\bDELETE\s+FROM\b/i)
})
test('068 guards: ledger uniqueness, outbox idempotency keys, service-role lock, RLS', () => {
  assert.match(sql, /UNIQUE \(account_id, idempotency_key\)/)
  for (const k of ['wpb_confirmed:', 'wpb_reminder:', 'wpb_followup:', 'wpb_cancelled:']) assert.ok(sql.includes(k), k)
  assert.match(sql, /ON CONFLICT \(account_id, idempotency_key\) DO NOTHING/)
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.%s FROM PUBLIC, anon, authenticated/); assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.%s TO service_role/)
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/); assert.match(sql, /resource[\s\S]*'wp:' \|\| v_wp/)
  assert.doesNotMatch(sql, /payment_status\s*=\s*'paid'\s*WHERE/) // paid is only ever copied from WordPress, never inferred
})
