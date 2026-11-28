import test from 'node:test'
import assert from 'node:assert/strict'
import { isEmojiOnly, isReactionEvent } from './emoji.ts'

test('emoji-only text is recognised', () => {
  for (const t of ['👍', '😊', '😂', '😭', '👍🏽', '👨‍👩‍👧', '❤️', '🇮🇳', '1️⃣', ' 👍 👍 ']) assert.equal(isEmojiOnly(t), true, t)
})
test('real text, digits and empties are not emoji-only', () => {
  for (const t of ['hi', 'ok 👍', '123', '#', '', '   ', null, undefined, 'yes']) assert.equal(isEmojiOnly(t as string), false, String(t))
})
test('emoji text is distinct from a reaction event', () => {
  assert.equal(isReactionEvent({ type: 'text' }), false)
  assert.equal(isReactionEvent({ type: 'reaction', reaction: { message_id: 'wamid.1' } }), true)
  assert.equal(isReactionEvent({ type: 'reaction' }), false)
})
