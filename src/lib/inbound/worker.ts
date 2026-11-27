import { computeBackoffMs, safeErrorSummary } from './backoff.ts'
import type { InboundEventKind } from './split-payload'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

export interface ClaimedEvent {
  id: string
  event_key: string
  kind: InboundEventKind
  payload: Record<string, unknown>
  attempts: number
  claim_token: string
}

export type EventProcessor = (ev: ClaimedEvent) => Promise<void>

export interface DrainOptions {
  batchSize?: number
  leaseSeconds?: number
  maxAttempts?: number
  now?: () => number
  random?: () => number
}

export interface DrainResult {
  claimed: number
  done: number
  retried: number
  dead: number
  lostLease: number
}

/**
 * Claim → process → complete/fail. Claiming is atomic in Postgres
 * (claim_inbound_events uses FOR UPDATE SKIP LOCKED + a lease), so two
 * workers (post-ack drain and cron) never process the same event.
 * Completion is fenced by claim_token: a worker whose lease expired and
 * was re-claimed cannot overwrite the new owner's outcome.
 */
export async function drainInbound(
  db: Db,
  processor: EventProcessor,
  opts: DrainOptions = {},
): Promise<DrainResult> {
  const batch = Math.min(Math.max(opts.batchSize ?? 25, 1), 100)
  const lease = opts.leaseSeconds ?? 120
  const maxAttempts = opts.maxAttempts ?? 6
  const now = opts.now ?? Date.now
  const result: DrainResult = { claimed: 0, done: 0, retried: 0, dead: 0, lostLease: 0 }

  const { data, error } = await db.rpc('claim_inbound_events', {
    p_limit: batch,
    p_lease_seconds: lease,
    p_max_attempts: maxAttempts,
  })
  if (error) throw new Error(`claim_inbound_events failed: ${error.message}`)
  const events = (data ?? []) as ClaimedEvent[]
  result.claimed = events.length

  for (const ev of events) {
    try {
      await processor(ev)
      const { data: upd, error: updErr } = await db
        .from('wa_inbound_events')
        .update({ status: 'done', processed_at: new Date(now()).toISOString(), last_error: null })
        .eq('id', ev.id)
        .eq('claim_token', ev.claim_token)
        .eq('status', 'running')
        .select('id')
      if (updErr) throw new Error(`complete failed: ${updErr.message}`)
      if (!upd || upd.length === 0) result.lostLease += 1
      else result.done += 1
    } catch (err) {
      const dead = ev.attempts >= maxAttempts
      const patch = dead
        ? { status: 'dead', last_error: safeErrorSummary(err), dead_at: new Date(now()).toISOString() }
        : {
            status: 'pending',
            last_error: safeErrorSummary(err),
            next_attempt_at: new Date(now() + computeBackoffMs(ev.attempts, {}, opts.random)).toISOString(),
          }
      const { data: upd } = await db
        .from('wa_inbound_events')
        .update(patch)
        .eq('id', ev.id)
        .eq('claim_token', ev.claim_token)
        .eq('status', 'running')
        .select('id')
      if (!upd || upd.length === 0) result.lostLease += 1
      else if (dead) result.dead += 1
      else result.retried += 1
    }
  }
  return result
}
