// Emoji-only inbound text (👍 😊 😂 😭 …). These are ordinary `type: "text"`
// messages — NOT reaction webhook events (`type: "reaction"`, which carries a
// target message id). They must be stored and shown, but must never trigger
// "unsupported value" / generic fallback replies, reprompts or AI answers.

const EMOJI_ONLY =
  /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|[‍️⃣#*0-9](?=[️⃣])|[‍️⃣\s])+$/u

/** True when the text contains at least one emoji and nothing else (whitespace/ZWJ/variation selectors ignored). */
export function isEmojiOnly(text: string | null | undefined): boolean {
  const t = (text ?? '').trim()
  if (!t || t.length > 64) return false
  return EMOJI_ONLY.test(t) && /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u.test(t)
}

/** A real WhatsApp reaction event (not emoji text). */
export function isReactionEvent(m: { type?: string; reaction?: { message_id?: string } }): boolean {
  return m.type === 'reaction' && !!m.reaction?.message_id
}
