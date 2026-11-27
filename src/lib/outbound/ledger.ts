// Durable outbound intent ledger. Pure orchestration over an injected store
// so every branch is unit-testable without Meta or a database.
//
// States: pending → sending → sent | rejected | uncertain
// - rejected  : Meta DEFINITELY refused (4xx / rate limit). Safe to retry (bounded).
// - uncertain : outcome unknown (timeout / network / 5xx / crash while
//               'sending'). Meta's send API has no idempotency key, so we
//               NEVER auto-resend; an operator reconciles (see docs).

export type IntentState = 'pending' | 'sending' | 'sent' | 'rejected' | 'uncertain'

export interface IntentRow {
  id: string
  idempotency_key: string
  state: IntentState
  attempts: number
  provider_message_id: string | null
  last_error: string | null
  payload?: Record<string, unknown> | null
}

export interface NewIntent {
  idempotency_key: string
  account_id: string
  conversation_id: string | null
  contact_id: string | null
  kind: 'session' | 'template'
  payload: Record<string, unknown>
}

export interface LedgerStore {
  /** Insert or return the existing row for this key. */
  begin(intent: NewIntent): Promise<{ created: boolean; row: IntentRow }>
  /** Compare-and-set into 'sending' from pending|rejected. false = lost the race. */
  markSending(id: string, from: IntentState[]): Promise<boolean>
  markSent(id: string, providerMessageId: string): Promise<void>
  markRejected(id: string, error: string): Promise<void>
  markUncertain(id: string, error: string): Promise<void>
}

export interface FailureShape {
  httpStatus?: number | null
  code?: number | null
  network?: boolean
  timeout?: boolean
  message?: string
}

/** Definite = Meta answered with a client error, so nothing was sent. */
export function classifyFailure(f: FailureShape): 'rejected' | 'uncertain' {
  if (f.network || f.timeout) return 'uncertain'
  const s = f.httpStatus ?? 0
  if (s === 429) return 'rejected' // rate limited: request not accepted
  if (s >= 400 && s < 500) return 'rejected'
  return 'uncertain' // 5xx / unknown: Meta may have accepted it
}

export const MAX_SEND_ATTEMPTS = 3

export type LedgerResult =
  | { status: 'sent'; providerMessageId: string; duplicate: boolean }
  | { status: 'rejected'; error: string; retryable: boolean }
  | { status: 'uncertain'; error: string }
  | { status: 'in_flight' }
  | { status: 'conflict' }

export async function sendOnce(
  store: LedgerStore,
  intent: NewIntent,
  send: () => Promise<{ providerMessageId: string }>,
  toFailure: (err: unknown) => FailureShape,
  opts: { authorize?: () => Promise<void>; expectedFingerprint?: string } = {},
): Promise<LedgerResult> {
  const { row } = await store.begin(intent)

  if (opts.expectedFingerprint && row.payload?.fingerprint !== opts.expectedFingerprint) {
    return { status: 'conflict' }
  }

  if (row.state === 'sent') {
    return { status: 'sent', providerMessageId: row.provider_message_id ?? '', duplicate: true }
  }
  if (row.state === 'uncertain') {
    return { status: 'uncertain', error: row.last_error ?? 'previous outcome unknown' }
  }
  if (row.state === 'sending') return { status: 'in_flight' }
  if (row.state === 'rejected' && row.attempts >= MAX_SEND_ATTEMPTS) {
    return { status: 'rejected', error: row.last_error ?? 'rejected', retryable: false }
  }

  // Throws to block. The row stays retryable and nothing has been sent.
  await opts.authorize?.()

  const won = await store.markSending(row.id, ['pending', 'rejected'])
  if (!won) return { status: 'in_flight' }

  try {
    const { providerMessageId } = await send()
    await store.markSent(row.id, providerMessageId)
    return { status: 'sent', providerMessageId, duplicate: false }
  } catch (err) {
    const f = toFailure(err)
    const msg = (f.message ?? (err instanceof Error ? err.message : String(err))).slice(0, 300)
    if (classifyFailure(f) === 'rejected') {
      await store.markRejected(row.id, msg)
      return { status: 'rejected', error: msg, retryable: row.attempts + 1 < MAX_SEND_ATTEMPTS }
    }
    await store.markUncertain(row.id, msg)
    return { status: 'uncertain', error: msg }
  }
}

/** Stable per logical send: NO retry counter, so retries reuse the row. */
export function intentKey(parts: {
  accountId: string
  scope: string // e.g. 'flow_run' | 'automation_exec'
  scopeId: string
  step: string // node key / step id
  seq?: number // nth message from the same step
}): string {
  return [parts.accountId, parts.scope, parts.scopeId, parts.step, parts.seq ?? 0].join(':')
}
