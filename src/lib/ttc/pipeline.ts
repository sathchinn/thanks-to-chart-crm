// Hybrid pipeline automation. `evaluateStage` is pure (unit-tested); `autoStageAccount` gathers VERIFIED
// business signals from the DB and asks SQL (ttc_move_deal, source='auto') to apply them — SQL enforces
// locks / forward-only rules, so a manual decision is never overridden.
import type { SupabaseClient } from '@supabase/supabase-js'
import { isEmojiOnly } from '../inbound/emoji.ts'

export const STAGES = [
  { key: 'new_lead', name: 'New Lead' }, { key: 'qualified', name: 'Qualified' }, { key: 'proposal_sent', name: 'Proposal Sent' },
  { key: 'not_qualified', name: 'Not Qualified' }, { key: 'won', name: 'Won' },
] as const
export type StageKey = (typeof STAGES)[number]['key']

export type QualifyingEvent = 'trial' | 'booking' | 'payment_link' | 'payment_paid'
export const ALL_EVENTS: readonly QualifyingEvent[] = ['trial', 'booking', 'payment_link', 'payment_paid']

export type Signals = {
  inboundTexts: string[]               // recent customer messages
  trial: 'none' | 'open' | 'active' | 'rejected'
  booking: boolean                     // pending/confirmed/completed booking
  paymentLink: boolean                 // a payment request was issued (created/pending)
  paid: boolean                        // provider-verified paid payment
}

const GREETINGS = new Set(['hi', 'hii', 'hello', 'hey', 'menu', 'start', 'help', 'yes', 'no', 'ok', 'okay', 'thanks', 'thank you', 'k', 'test'])
/** A message that shows real intent: has letters/digits, is not emoji-only and not a bare greeting/acknowledgement. */
export const isMeaningful = (t: string) => {
  const n = t.trim().toLowerCase().replace(/[.!?\s]+$/g, '')
  return !isEmojiOnly(t) && /[\p{L}\p{N}]/u.test(t) && n.length >= 3 && !GREETINGS.has(n)
}
/** Distinct meaningful messages: the same text repeated 10x counts once (repetition is not intent). */
export const distinctMeaningful = (texts: string[]) => new Set(texts.filter(isMeaningful).map((t) => t.trim().toLowerCase().replace(/\s+/g, ' '))).size

/** `enabled` = events the account allows to move leads automatically (default: all). */
export function evaluateStage(s: Signals, enabled: ReadonlySet<QualifyingEvent> = new Set(ALL_EVENTS)): StageKey {
  if (s.paid && enabled.has('payment_paid')) return 'won'
  if (s.paymentLink && enabled.has('payment_link')) return 'proposal_sent'
  const meaningful = distinctMeaningful(s.inboundTexts) >= 1
  if (((s.trial === 'open' || s.trial === 'active') && enabled.has('trial') || s.booking && enabled.has('booking')) && meaningful) return 'qualified'
  if (s.trial === 'rejected' && !s.booking && enabled.has('trial')) return 'not_qualified'
  return 'new_lead'
}

const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n))

/** Evaluate open, unlocked deals of the account's TTC pipeline and apply automatic moves. */
export async function autoStageAccount(db: SupabaseClient, accountId: string, limit = 200, only?: { contactIds: string[] }): Promise<{ checked: number; moved: number }> {
  const { data: cfg } = await db.from('ttc_settings').select('*').eq('account_id', accountId).maybeSingle()
  const enabled = new Set<QualifyingEvent>(((cfg as { qualifying_events?: string[] } | null)?.qualifying_events ?? ALL_EVENTS) as QualifyingEvent[])
  let dq = db.from('deals').select('id, contact_id, pipeline_stages!inner(stage_key), pipelines!inner(is_ttc)')
    .eq('account_id', accountId).eq('pipelines.is_ttc', true).in('status', ['open', 'lost']).eq('stage_locked', false)
  if (only) dq = dq.in('contact_id', only.contactIds)
  const { data: deals } = await dq.order('updated_at').limit(limit)
  if (!deals?.length) return { checked: 0, moved: 0 }
  const contactIds = [...new Set(deals.map((d) => d.contact_id as string))]
  const personOf = new Map<string, string>()
  const inbound = new Map<string, string[]>()
  for (const ids of chunk(contactIds, 100)) {
    const { data: cp } = await db.from('ttc_contact_person').select('contact_id, person_id').eq('account_id', accountId).in('contact_id', ids)
    for (const r of cp ?? []) personOf.set(r.contact_id as string, r.person_id as string)
    const { data: convs } = await db.from('conversations').select('id, contact_id').eq('account_id', accountId).in('contact_id', ids)
    const convContact = new Map((convs ?? []).map((c) => [c.id as string, c.contact_id as string]))
    if (convs?.length) {
      const { data: msgs } = await db.from('messages').select('conversation_id, content_text').in('conversation_id', [...convContact.keys()])
        .eq('sender_type', 'customer').eq('content_type', 'text').order('created_at', { ascending: false }).limit(ids.length * 10)
      for (const m of msgs ?? []) {
        const c = convContact.get(m.conversation_id as string)!
        const arr = inbound.get(c) ?? []; if (arr.length < 10 && m.content_text) arr.push(m.content_text as string); inbound.set(c, arr)
      }
    }
  }
  const personIds = [...new Set(personOf.values())]
  const trial = new Map<string, Signals['trial']>(), booking = new Set<string>(), link = new Set<string>(), paid = new Set<string>()
  for (const ids of chunk(personIds, 100)) {
    const [t, b, p] = await Promise.all([
      db.from('ttc_trial').select('person_id, access_status').eq('account_id', accountId).is('superseded_by', null).in('person_id', ids),
      db.from('ttc_booking').select('person_id').eq('account_id', accountId).in('status', ['pending', 'confirmed', 'completed']).in('person_id', ids),
      db.from('ttc_payment').select('person_id, status').eq('account_id', accountId).in('person_id', ids),
    ])
    for (const r of t.data ?? []) {
      const st = r.access_status as string, cur = trial.get(r.person_id as string)
      const v: Signals['trial'] = st === 'active' ? 'active' : st === 'rejected' ? 'rejected' : ['pending', 'under_review', 'approved'].includes(st) ? 'open' : 'none'
      if (v === 'active' || !cur || cur === 'none' || cur === 'rejected') trial.set(r.person_id as string, v)
    }
    for (const r of b.data ?? []) booking.add(r.person_id as string)
    for (const r of p.data ?? []) {
      if (r.status === 'paid' || r.status === 'partially_refunded') paid.add(r.person_id as string)
      else if (r.status === 'created' || r.status === 'pending') link.add(r.person_id as string)
    }
  }
  let moved = 0
  for (const d of deals) {
    const pid = personOf.get(d.contact_id as string)
    const to = evaluateStage({
      inboundTexts: inbound.get(d.contact_id as string) ?? [], trial: pid ? trial.get(pid) ?? 'none' : 'none',
      booking: !!pid && booking.has(pid), paymentLink: !!pid && link.has(pid), paid: !!pid && paid.has(pid),
    }, enabled)
    const { data } = await db.rpc('ttc_move_deal', { p_account_id: accountId, p_deal_id: d.id, p_to_key: to, p_source: 'auto', p_reason: 'verified business events', p_actor: null })
    if (data === 'moved') moved++
  }
  return { checked: deals.length, moved }
}

/** Create a New Lead deal for every linked contact that has none yet (so the board shows real customers). */
export async function seedDeals(db: SupabaseClient, accountId: string, contactIds?: string[], limit = 300): Promise<number> {
  const { data: acct } = await db.from('accounts').select('owner_user_id').eq('id', accountId).maybeSingle()
  if (!acct) return 0
  const { data: pid } = await db.rpc('ttc_ensure_sales_pipeline', { p_account_id: accountId, p_user_id: acct.owner_user_id })
  if (!pid) return 0
  let cq = db.from('ttc_contact_person').select('contact_id, contacts!inner(name)').eq('account_id', accountId).order('linked_at', { ascending: false }).limit(limit)
  if (contactIds) cq = cq.in('contact_id', contactIds)
  const { data: links } = await cq
  if (!links?.length) return 0
  const ids = links.map((l) => l.contact_id as string)
  const { data: have } = await db.from('deals').select('contact_id').eq('pipeline_id', pid).eq('is_ttc', true).eq('status', 'open').in('contact_id', ids)
  const haveSet = new Set((have ?? []).map((d) => d.contact_id as string))
  const { data: lost } = await db.from('deals').select('contact_id').eq('pipeline_id', pid).eq('is_ttc', true).in('status', ['won', 'lost']).in('contact_id', ids)
  const closed = new Set((lost ?? []).map((d) => d.contact_id as string)) // a closed deal means the customer already went through the pipeline
  const todo = links.filter((l) => !haveSet.has(l.contact_id as string) && !closed.has(l.contact_id as string))
  if (!todo.length) return 0
  const { data: st } = await db.from('pipeline_stages').select('id').eq('pipeline_id', pid).eq('stage_key', 'new_lead').single()
  const rows = todo.map((l) => ({
    account_id: accountId, user_id: acct.owner_user_id, pipeline_id: pid, stage_id: st!.id, contact_id: l.contact_id, is_ttc: true,
    title: ((l.contacts as unknown as { name: string | null } | null)?.name) || 'New customer',
  }))
  const bulk = await db.from('deals').insert(rows).select('id')
  if (!bulk.error) return bulk.data?.length ?? 0
  if (bulk.error.code !== '23505') throw new Error(bulk.error.message)
  let made = 0 // a concurrent request created some of them: insert one by one, skipping duplicates
  for (const r of rows) { const one = await db.from('deals').insert(r).select('id'); if (!one.error) made += one.data?.length ?? 0 }
  return made
}

/** Event-driven qualification: call right after a verified event (inbound text, trial, booking, payment). Never throws. */
export async function qualifyNow(db: SupabaseClient, accountId: string, who: { contactId?: string | null; personId?: string | null }): Promise<void> {
  try {
    const ids = new Set<string>()
    if (who.contactId) ids.add(who.contactId)
    if (who.personId) {
      const { data } = await db.from('ttc_contact_person').select('contact_id').eq('account_id', accountId).eq('person_id', who.personId)
      for (const r of data ?? []) ids.add(r.contact_id as string)
    }
    if (!ids.size) return
    const only = [...ids]
    await seedDeals(db, accountId, only)
    await autoStageAccount(db, accountId, 10, { contactIds: only })
  } catch (e) { console.error('[ttc] qualifyNow failed:', (e as Error).message) }
}
