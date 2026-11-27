import type { InboundEventInsert } from './split-payload'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

/**
 * Durably store events. Duplicates (same event_key) are ignored, so Meta
 * retries are harmless. Returns ok:false when storage failed, in which
 * case the caller must NOT ack with 2xx.
 */
export async function persistInboundEvents(
  db: Db,
  events: InboundEventInsert[],
): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  try {
    const { error } = await db
      .from('wa_inbound_events')
      .upsert(events, { onConflict: 'event_key', ignoreDuplicates: true })
    if (error) return { ok: false, error: String(error.message ?? error) }
    return { ok: true, count: events.length }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
