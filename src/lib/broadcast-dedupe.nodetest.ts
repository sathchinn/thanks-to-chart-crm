import test from 'node:test'
import assert from 'node:assert/strict'
import { dedupeById } from './broadcast-dedupe.ts'

test('dedupeById keeps first occurrence and counts removals', () => {
  const r = dedupeById([{ id: 'a' }, { id: 'b' }, { id: 'a' }, { id: 'a' }])
  assert.deepEqual(r.unique.map((x) => x.id), ['a', 'b']); assert.equal(r.removed, 2)
})
