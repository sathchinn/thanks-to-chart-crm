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

export type Signals = {
  inboundTexts: string[]               // recent customer messages
  trial: 'none' | 'open' | 'active' | 'rejected'
  booking: boolean                     // pending/confirmed/completed booking
  paymentLink: boolean                 // a payment request was issued (created/pending)
  paid: boolean                        // provider-verified paid payment
}

/** A message that shows real intent: has a letter/digit and is not emoji-only. */
export const isMeaningful = (t: string) => !isEmojiOnly(t) && /[\p{L}\p{N}]/u.test(t) && t.trim().length >= 2

export function evaluateStage(s: Signals): StageKey {
  if (s.paid) return 'won'
  if (s.paymentLink) return 'proposal_sent'
  const meaningful = s.inboundTexts.some(isMeaningful)
  if ((s.trial === 'open' || s.trial === 'active' || s.booking) && meaningful) return 'qualified'
  if (s.trial === 'rejected' && !s.booking) return 'not_qualified'
  return 'new_lead'
}

const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n))

/** Evaluate open, unlocked deals of the account's TTC pipeline and apply automatic moves. */
export async function autoStageAccount(db: SupabaseClient, accountId: string, limit = 200): Promise<{ checked: number; moved: number }> {
  const { data: deals } = await db.from('deals').select('id, contact_id, pipeline_stages!inner(stage_key), pipelines!inner(is_ttc)')
    .eq('account_id', accountId).eq('pipelines.is_ttc', true).in('status', ['open', 'lost']).eq('stage_locked', false)
    .order('updated_at').limit(limit)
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
    })
    const { data } = await db.rpc('ttc_move_deal', { p_account_id: accountId, p_deal_id: d.id, p_to_key: to, p_source: 'auto', p_reason: 'verified business events', p_actor: null })
    if (data === 'moved') moved++
  }
  return { checked: deals.length, moved }
}
