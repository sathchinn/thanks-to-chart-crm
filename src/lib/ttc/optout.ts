// Central STOP / opt-out recognition. Pure matching; persistence in service.

const STOP_RE = /^\s*(stop|stop all|unsubscribe|opt[\s-]?out|cancel subscription|remove me)\s*[.!]*\s*$/i
const START_RE = /^\s*(start|subscribe|opt[\s-]?in|unstop)\s*[.!]*\s*$/i

export type OptOutIntent = 'stop' | 'start' | null

/** Whole-message match only: "please don't stop the trial" must NOT opt out. */
export function classifyOptOutText(text: string | null | undefined): OptOutIntent {
  const t = (text ?? '').trim()
  if (!t || t.length > 40) return null
  if (STOP_RE.test(t)) return 'stop'
  if (START_RE.test(t)) return 'start'
  return null
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

export async function isOptedOut(db: Db, accountId: string, contactId: string): Promise<boolean> {
  const { data, error } = await db
    .from('ttc_optout')
    .select('opted_out')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .maybeSingle()
  if (error) throw new Error(`optout lookup failed: ${error.message}`)
  return !!data?.opted_out
}

/** Atomic upsert + audit via SQL function; returns whether the state changed. */
export async function setOptOut(
  db: Db,
  a: { accountId: string; contactId: string; optedOut: boolean; source: string },
): Promise<{ changed: boolean }> {
  const { data, error } = await db.rpc('ttc_set_optout', {
    p_account_id: a.accountId,
    p_contact_id: a.contactId,
    p_opted_out: a.optedOut,
    p_source: a.source,
  })
  if (error) throw new Error(`optout update failed: ${error.message}`)
  return { changed: !!data }
}

/**
 * Called by the inbound processor BEFORE flow/automation dispatch.
 * consumed=true means the message was a STOP/START and must not reach
 * flows, automations or AI reply.
 */
export async function handleInboundOptOut(
  db: Db,
  a: { accountId: string; contactId: string; text: string | null | undefined },
): Promise<{ consumed: boolean; intent: OptOutIntent; changed: boolean }> {
  const intent = classifyOptOutText(a.text)
  if (!intent) return { consumed: false, intent: null, changed: false }
  const { changed } = await setOptOut(db, {
    accountId: a.accountId,
    contactId: a.contactId,
    optedOut: intent === 'stop',
    source: 'inbound_keyword',
  })
  return { consumed: true, intent, changed }
}
