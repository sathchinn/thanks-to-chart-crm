// Production wiring for the WhatsApp booking journey + WordPress sync. Sends only through the central
// outbound transport (engineSend*); books only through the WordPress REST routes (authoritative).
import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { engineSendInteractive, engineSendText } from '@/lib/automations/meta-send'
import { SendBlockedError } from '@/lib/outbound/transport-core'
import { handleButtons, isJourneyReply, parseFollowupReply, welcome, type BookResult, type Format, type JourneyDeps, type Out, type Session } from './wa-journey'
import { parseWpPayload, syncIdempotencyKey, type WpSyncPayload } from './wp-sync'

export const journeyEnabled = () => process.env.TTC_JOURNEY_ENABLED === 'true' && !!process.env.TTC_WP_REST_BASE
const programs = (): Partial<Record<Format, string>> => { try { return JSON.parse(process.env.TTC_WP_PROGRAMS ?? '{}') } catch { return {} } }

export async function syncWpBooking(db: SupabaseClient, accountId: string, p: WpSyncPayload) {
  const { data, error } = await db.rpc('ttc_wp_sync_booking', { p_account_id: accountId, p, p_idempotency_key: syncIdempotencyKey(p) })
  if (error) { console.error('[ttc-sync] rpc failed', error.code); throw new Error('database_error') }
  return data as Record<string, unknown>
}

async function wp(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const base = process.env.TTC_WP_REST_BASE!.replace(/\/?$/, '/')
  const res = await fetch(base + path, { ...init, signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/json', ...(process.env.TTC_WP_BOOK_SECRET ? { 'x-ttc-server-key': process.env.TTC_WP_BOOK_SECRET } : {}), ...(init?.headers ?? {}) }, cache: 'no-store' })
  return (await res.json().catch(() => ({ ok: false, message: 'Unexpected server response.' }))) as Record<string, unknown>
}

export function journeyDeps(accountId: string, db: SupabaseClient = supabaseAdmin(), options: { windowDays?: number; maxDates?: number } = {}): JourneyDeps {
  const offset = process.env.TTC_WP_UTC_OFFSET ?? '+05:30'
  return {
    // This Automation Builder action is intentionally free online training only.
    programFor: (f) => f === 'online' ? (programs().online ?? null) : null, now: () => new Date(), windowDays: Math.max(7, Math.min(60, options.windowDays ?? (Number(process.env.TTC_WP_WINDOW_DAYS ?? 30) || 30))), maxDates: Math.max(3, Math.min(10, options.maxDates ?? 10)),
    async availability(pid, month) { const j = await wp(`availability?program=${encodeURIComponent(pid)}&month=${encodeURIComponent(month)}`); return j.ok ? ((j.days as never) ?? {}) : {} },
    book: async (body) => (await wp('book', { method: 'POST', body: JSON.stringify(body) })) as unknown as BookResult,
    async getSession(key) {
      const { data } = await db.from('ttc_wa_booking_session').select('step,state,status,result,expires_at').eq('account_id', accountId).eq('session_key', key).maybeSingle()
      return (data as Session | null) ?? null
    },
    async saveSession(key, patch) {
      const row = { account_id: accountId, session_key: key, channel: key.startsWith('btn:') ? 'buttons' : 'flow', updated_at: new Date().toISOString(), ...patch }
      const { error } = await db.from('ttc_wa_booking_session').upsert(row, { onConflict: 'account_id,session_key' })
      if (error) throw new Error('session_save_failed')
    },
    async onBooked(i) {
      await db.rpc('ttc_wp_tag_journey', { p_account_id: accountId, p_wp_booking_id: i.wpId, p_journey: i.journey, p_format: i.format, p_flow_token: i.journey === 'whatsapp_flow' ? i.sessionKey : null })
      const s = i.book.summary ?? {}
      const p = parseWpPayload({ wp_booking_id: i.wpId, version: 1, event: 'created', program_id: i.programId, program_title: s.program ?? 'Free training', training_format: i.format,
        duration_minutes: s.duration ?? 60, starts_at: `${i.date}T${i.time}:00${offset}`, customer_name: i.customer.name, customer_email: i.customer.email, customer_phone: i.customer.phone,
        amount: 0, status: i.book.status === 'confirmed' ? 'confirmed' : 'pending', payment_status: 'free', journey: i.journey, join_info: i.book.link ?? s.place ?? null }, process.env.TTC_WP_DEFAULT_CC ?? '91')
      await syncWpBooking(db, accountId, p)
    },
  }
}

async function sendOut(a: { accountId: string; userId: string; conversationId: string; contactId: string; msgId: string }, outs: Out[]) {
  for (const [i, o] of outs.entries()) {
    const base = { accountId: a.accountId, userId: a.userId, conversationId: a.conversationId, contactId: a.contactId, idempotency: { scope: 'ttc_event' as const, scopeId: a.msgId, step: `journey:${i}` } }
    try { if (o.kind === 'text') await engineSendText({ ...base, text: o.body }); else await engineSendInteractive({ ...base, payload: o as never }) }
    catch (e) { if (!(e instanceof SendBlockedError)) throw e; console.warn('[ttc-journey] send blocked by policy') }
  }
}

/** Start the WordPress-backed WhatsApp booking journey from an Automation Builder step. */
export async function startTtcBookingFromAutomation(a: {
  accountId: string
  userId: string
  contactId: string
  conversationId: string
  msgId: string
  config?: unknown
}): Promise<string> {
  if (!journeyEnabled()) throw new Error('WhatsApp booking is disabled or WordPress is not configured.')
  if (programs().online !== '460') throw new Error('WhatsApp booking is configured for free online training program 460 only.')
  const db = supabaseAdmin()
  const { data: contact, error } = await db
    .from('contacts')
    .select('name,email,phone')
    .eq('id', a.contactId)
    .eq('account_id', a.accountId)
    .maybeSingle()
  if (error || !contact) throw new Error('Could not load the WhatsApp contact for booking.')
  const bookingConfig =
    a.config && typeof a.config === 'object'
      ? (a.config as { window_days?: unknown; max_dates?: unknown })
      : {}
  const deps = journeyDeps(a.accountId, db, {
    windowDays: Number(bookingConfig.window_days ?? 30),
    maxDates: Number(bookingConfig.max_dates ?? 10),
  })
  const key = `btn:${a.contactId}`
  const outs = await handleButtons(key, { replyId: 'ttcj:start' }, contact, deps)
  await sendOut({ accountId: a.accountId, userId: a.userId, conversationId: a.conversationId,
    contactId: a.contactId, msgId: a.msgId }, outs)
  return 'Started free online WordPress booking journey (program 460).'
}

/** Called from the inbound webhook. Returns true when the message was handled by the booking journey. Never throws. */
export async function handleTtcInbound(a: { accountId: string; userId: string; contactId: string; conversationId: string; msgId: string; replyId?: string | null; text?: string | null }): Promise<boolean> {
  try {
    const db = supabaseAdmin()
    const target = { accountId: a.accountId, userId: a.userId, conversationId: a.conversationId, contactId: a.contactId, msgId: a.msgId }
    // 1) post-training trial interest
    const fu = parseFollowupReply(a.replyId, a.text)
    if (fu) {
      let bookingId = fu.bookingId
      if (!bookingId) {
        const { data } = await db.from('ttc_booking').select('id').eq('account_id', a.accountId).eq('contact_id', a.contactId).is('trial_interest', null)
          .eq('payment_status', 'free').lt('ends_at', new Date().toISOString()).gt('ends_at', new Date(Date.now() - 7 * 864e5).toISOString())
          .order('ends_at', { ascending: false }).limit(1)
        bookingId = data?.[0]?.id as string | undefined
        const { data: sent } = bookingId ? await db.from('ttc_event_outbox').select('id').eq('account_id', a.accountId).eq('idempotency_key', `wpb_followup:${(await db.from('ttc_booking').select('external_ref').eq('id', bookingId).maybeSingle()).data?.external_ref}`).eq('state', 'sent').maybeSingle() : { data: null }
        if (!sent) bookingId = undefined // only treat as a reply if we actually sent the follow-up
      }
      if (bookingId) {
        const { data } = await db.rpc('ttc_record_trial_interest', { p_account_id: a.accountId, p_booking_id: bookingId, p_interest: fu.interest })
        if ((data as { result?: string } | null)?.result === 'ok')
          await sendOut(target, [{ kind: 'text', body: fu.interest === 'interested' ? 'Great! Our team will message you shortly to set up your 7-day free trial.' : 'No problem — thanks for joining the training. Message us anytime.' }])
        return true
      }
    }
    if (!journeyEnabled()) return false
    // 2) interactive booking journey
    const key = `btn:${a.contactId}`
    const deps = journeyDeps(a.accountId, db)
    // Let the Automation Builder's interactive_reply trigger own the entry action.
    if (a.replyId === 'ttcj:start' || a.replyId === 'ttc_book_whatsapp') return false
    const sess = await deps.getSession(key)
    const active = !!sess && sess.status === 'open' && sess.step !== 'start' && new Date(sess.expires_at) > new Date()
    // The automation builder owns the entry menu; a bare keyword start is opt-in only.
    const wantsStart = process.env.TTC_JOURNEY_KEYWORD === 'true' && /^(book|booking|book free training|free training|book a session)$/i.test((a.text ?? '').trim())
    if (!(isJourneyReply(a.replyId) || wantsStart || (active && sess!.step.startsWith('await_')))) return false
    const { data: c } = await db.from('contacts').select('name,email,phone').eq('id', a.contactId).eq('account_id', a.accountId).maybeSingle()
    const outs = wantsStart && !isJourneyReply(a.replyId) ? [welcome()] : await handleButtons(key, { replyId: a.replyId, text: a.text }, c ?? {}, deps)
    await sendOut(target, outs)
    return true
  } catch (e) { console.error('[ttc-journey] inbound failed', (e as Error).message); return false }
}
