// Premium WhatsApp free-training booking journey: Flow data-exchange handler + buttons/list fallback.
// Pure logic with injected deps (no I/O imports) so it is node-testable. The WordPress booking
// engine stays authoritative: availability and booking both go through the WordPress REST routes.
import { normalizeWpPhone } from './wp-sync.ts'

export type Format = 'online' | 'workshop'
export const FORMATS: Record<Format, { title: string; description: string }> = {
  online: { title: 'Online Training', description: 'Join live from anywhere' },
  workshop: { title: 'Workshop / Group Training', description: 'Learn together in a group session' },
}
export type Slots = Record<string, { t: string; left: number }[]>
export interface BookResult { ok: boolean; id?: number | string; status?: string; message?: string; order?: unknown; link?: string
  summary?: { program?: string; date?: string; time?: string; duration?: number; mode?: string; price?: number; place?: string } }
export interface Session { step: string; state: Record<string, unknown>; status: string; result: Record<string, unknown> | null; expires_at: string }
export interface JourneyDeps {
  programFor(f: Format): string | null
  availability(programId: string, month: string): Promise<Slots>
  book(body: Record<string, unknown>): Promise<BookResult>
  getSession(key: string): Promise<Session | null>
  saveSession(key: string, patch: Partial<Session> & { wp_booking_id?: string }): Promise<void>
  onBooked(info: { wpId: string; format: Format; sessionKey: string; journey: 'whatsapp_flow' | 'whatsapp_buttons'; book: BookResult;
    customer: { name: string; email: string; phone: string }; programId: string; date: string; time: string }): Promise<void>
  now(): Date
  windowDays: number
  maxDates?: number
}

const pad = (n: number) => String(n).padStart(2, '0')
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const months = (from: Date, days: number) => { const out = new Set<string>(); for (let i = 0; i <= days; i += 7) { const d = new Date(from.getTime() + i * 864e5); out.add(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`) } const e = new Date(from.getTime() + days * 864e5); out.add(`${e.getFullYear()}-${pad(e.getMonth() + 1)}`); return [...out] }
export const fmtTime = (t: string) => { const [h, m] = t.split(':').map(Number); return `${(h % 12) || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}` }
export const fmtDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
const isFormat = (v: unknown): v is Format => v === 'online' || v === 'workshop'

/** Live availability inside the booking window: { date -> slots with seats left }. */
export async function liveDays(deps: JourneyDeps, f: Format): Promise<Slots> {
  const pid = deps.programFor(f); if (!pid) return {}
  const now = deps.now(), last = ymd(new Date(now.getTime() + deps.windowDays * 864e5)), today = ymd(now)
  const out: Slots = {}
  for (const m of months(now, deps.windowDays)) {
    const days = await deps.availability(pid, m)
    for (const [d, sl] of Object.entries(days)) { const open = sl.filter((s) => s.left > 0); if (open.length && d >= today && d <= last) out[d] = open }
  }
  return out
}

// ---------------- Flow (data exchange) ----------------
export interface FlowReq { action: string; screen?: string; flow_token?: string; data?: Record<string, unknown> }
export interface FlowRes { status: number; body: Record<string, unknown> }
const screen = (s: string, data: Record<string, unknown> = {}): FlowRes => ({ status: 200, body: { screen: s, data } })

async function dateScreen(deps: JourneyDeps, f: Format, err?: string): Promise<FlowRes> {
  const days = await liveDays(deps, f), now = deps.now(), keys = Object.keys(days).sort()
  if (!keys.length) return screen('FORMAT', { error_message: 'No dates are open for this training right now. Please try again soon.' })
  const unavailable: string[] = []
  for (let d = new Date(`${keys[0]}T12:00:00`); ymd(d) <= keys[keys.length - 1]; d = new Date(d.getTime() + 864e5)) if (!days[ymd(d)]) unavailable.push(ymd(d))
  return screen('DATE', { format: f, format_title: FORMATS[f].title, min_date: keys[0], max_date: keys[keys.length - 1], unavailable_dates: unavailable,
    has_error: !!err, error_message: err ?? '', today: ymd(now) })
}
async function slotScreen(deps: JourneyDeps, f: Format, date: string, err?: string): Promise<FlowRes> {
  const slots = (await liveDays(deps, f))[date]
  if (!slots?.length) return dateScreen(deps, f, 'That date just filled up. Please choose another date.')
  return screen('SLOT', { format: f, date, date_label: fmtDay(date), slots: slots.map((s) => ({ id: s.t, title: fmtTime(s.t), description: s.left <= 5 ? `${s.left} seats left` : 'Available' })),
    has_error: !!err, error_message: err ?? '' })
}
export function validateDetails(d: Record<string, unknown>) {
  const name = String(d.name ?? '').trim(), email = String(d.email ?? '').trim(), phoneRaw = String(d.phone ?? '').trim()
  const errors: Record<string, string> = {}
  if (name.length < 2 || name.length > 80) errors.name = 'Enter your full name'
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 200) errors.email = 'Enter a valid email address'
  const phone = normalizeWpPhone(phoneRaw)
  if (!phone) errors.phone = 'Enter your mobile with country code, e.g. +91 98765 43210'
  return { ok: !Object.keys(errors).length, errors, name, email, phone: phone ? `+${phone}` : '' }
}

export async function handleFlow(req: FlowReq, deps: JourneyDeps): Promise<FlowRes> {
  if (req.action === 'ping') return { status: 200, body: { data: { status: 'active' } } }
  const token = typeof req.flow_token === 'string' && req.flow_token.length >= 8 && req.flow_token.length <= 200 ? req.flow_token : null
  if (!token) return { status: 427, body: { error_msg: 'Session expired. Please start again.' } }
  const sess = await deps.getSession(token)
  if (sess && (sess.status === 'expired' || new Date(sess.expires_at) < deps.now()) && sess.status !== 'completed') return { status: 427, body: { error_msg: 'Session expired. Please start again.' } }
  if (sess?.status === 'completed' && sess.result) return screen('SUCCESS', sess.result) // double tap / retry
  const d = req.data ?? {}
  try {
    if (req.action === 'INIT') { await deps.saveSession(token, { step: 'format', state: {} }); return screen('FORMAT', {}) }
    if (req.action === 'BACK') {
      const s = (sess?.state ?? {}) as Record<string, unknown>
      if (req.screen === 'DATE') return screen('FORMAT', {})
      if (req.screen === 'SLOT' && isFormat(s.format)) return dateScreen(deps, s.format)
      if (req.screen === 'DETAILS' && isFormat(s.format) && typeof s.date === 'string') return slotScreen(deps, s.format, s.date)
      if (req.screen === 'REVIEW') return screen('DETAILS', { ...(s.details as object ?? {}) })
      return screen('FORMAT', {})
    }
    const act = String(d.action ?? '')
    if (act === 'select_format') {
      if (!isFormat(d.format) || !deps.programFor(d.format)) return screen('FORMAT', { error_message: 'Please choose a training format.' })
      await deps.saveSession(token, { step: 'date', state: { format: d.format } }); return dateScreen(deps, d.format)
    }
    const st = (sess?.state ?? {}) as Record<string, unknown>
    const f = isFormat(st.format) ? st.format : isFormat(d.format) ? d.format : null
    if (!f) return screen('FORMAT', { error_message: 'Please choose a training format.' })
    if (act === 'select_date') {
      const date = String(d.date ?? ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return dateScreen(deps, f, 'Please choose a date.')
      await deps.saveSession(token, { step: 'slot', state: { format: f, date } }); return slotScreen(deps, f, date)
    }
    const date = String(st.date ?? d.date ?? '')
    if (act === 'select_slot') {
      const time = String(d.time ?? ''); const ok = (await liveDays(deps, f))[date]?.some((s) => s.t === time)
      if (!ok) return slotScreen(deps, f, date, 'That time was just taken. Please pick another.')
      await deps.saveSession(token, { step: 'details', state: { format: f, date, time } })
      return screen('DETAILS', { format: f, date, time })
    }
    const time = String(st.time ?? d.time ?? '')
    if (act === 'submit_details') {
      const v = validateDetails(d)
      if (!v.ok) return screen('DETAILS', { format: f, date, time, name: v.name, email: v.email, phone: String(d.phone ?? ''), error_name: v.errors.name ?? '', error_email: v.errors.email ?? '', error_phone: v.errors.phone ?? '' })
      const details = { name: v.name, email: v.email, phone: v.phone }
      await deps.saveSession(token, { step: 'review', state: { format: f, date, time, details } })
      return screen('REVIEW', { summary_format: FORMATS[f].title, summary_when: `${fmtDay(date)} · ${fmtTime(time)}`, summary_name: v.name, summary_contact: `${v.email} · ${v.phone}`, status_line: 'FREE · Pending your confirmation' })
    }
    if (act === 'confirm') {
      const det = st.details as { name: string; email: string; phone: string } | undefined
      if (!det) return screen('DETAILS', { format: f, date, time })
      const pid = deps.programFor(f)!
      if (!(await liveDays(deps, f))[date]?.some((s) => s.t === time)) { await deps.saveSession(token, { step: 'slot' }); return slotScreen(deps, f, date, 'That time was just taken. Please pick another.') }
      const res = await deps.book({ program: Number(pid) || pid, date, time, name: det.name, email: det.email, phone: det.phone, notes: 'Booked via WhatsApp Flow', website: '', payment: 'online' })
      if (!res.ok || res.id == null) {
        if (/slot|schedule|full|seat/i.test(res.message ?? '')) return slotScreen(deps, f, date, 'That time was just taken. Please pick another.')
        return screen('REVIEW', { summary_format: FORMATS[f].title, summary_when: `${fmtDay(date)} · ${fmtTime(time)}`, summary_name: det.name, summary_contact: `${det.email} · ${det.phone}`, status_line: 'FREE', error_message: 'We could not complete the booking. Please tap Confirm to retry.' })
      }
      if (res.order || (res.summary?.price ?? 0) > 0) return screen('REVIEW', { error_message: 'This program is not free. Please book on our website.', summary_format: FORMATS[f].title, summary_when: '', summary_name: det.name, summary_contact: '', status_line: '' })
      const wpId = String(res.id)
      const result = { reference: `TTC-${wpId}`, status_label: res.status === 'confirmed' ? 'Confirmed' : 'Received', free_label: 'FREE', format: FORMATS[f].title,
        when: `${fmtDay(date)} · ${fmtTime(time)} IST`, join_info: res.link ? `Join link: ${res.link}` : res.summary?.place ? `Venue: ${res.summary.place}` : 'Joining details will be shared on WhatsApp.' }
      await deps.saveSession(token, { step: 'done', status: 'completed', result, wp_booking_id: wpId, state: { format: f, date, time } })
      try { await deps.onBooked({ wpId, format: f, sessionKey: token, journey: 'whatsapp_flow', book: res, customer: det, programId: pid, date, time }) } catch (e) { console.error('[ttc-journey] post-book sync failed (WordPress booking is saved)', (e as Error).message) }
      return screen('SUCCESS', result)
    }
    return screen('FORMAT', {})
  } catch (e) {
    console.error('[ttc-journey] flow error', (e as Error).message)
    return screen(req.screen ?? 'FORMAT', { error_message: 'Something went wrong. Please try again.' })
  }
}

// ---------------- Interactive buttons / list journey (works from the automation builder) ----------------
export type Out = { kind: 'buttons'; body: string; header?: string; footer?: string; buttons: { id: string; title: string }[] }
  | { kind: 'list'; body: string; button_label: string; header?: string; footer?: string; sections: { title: string; rows: { id: string; title: string; description?: string }[] }[] }
  | { kind: 'text'; body: string }
export const J = { start: 'ttcj:start', fmt: 'ttcj:fmt:', date: 'ttcj:date:', slot: 'ttcj:slot:', ok: 'ttcj:ok', cancel: 'ttcj:cancel', change: 'ttcj:change',
  nameOk: 'ttcj:name_ok', nameEdit: 'ttcj:name_edit', emailOk: 'ttcj:email_ok', emailEdit: 'ttcj:email_edit', phoneOk: 'ttcj:phone_ok', phoneEdit: 'ttcj:phone_edit' }
/** Button IDs the automation/flow builder can use (the builder slugifies ids, so ':' is not typeable there). */
export const BUILDER_START_IDS = ['ttc_book_whatsapp', 'ttcj:start']
export const isJourneyReply = (id: string | null | undefined) => !!id && (id.startsWith('ttcj:') || BUILDER_START_IDS.includes(id))

export const welcome = (): Out => ({ kind: 'buttons', header: 'ThanksToChart', body: 'Welcome! Book your free training session right here on WhatsApp — it takes under a minute.', footer: 'Free training · no payment needed',
  buttons: [{ id: J.start, title: 'Book free training' }, { id: J.cancel, title: 'Not now' }] })
const formatPick = (deps: JourneyDeps): Out => ({ kind: 'buttons', header: 'Step 1 of 5', body: 'Which training format suits you?', buttons: (Object.keys(FORMATS) as Format[]).filter((f) => !!deps.programFor(f)).map((f) => ({ id: `${J.fmt}${f}`, title: FORMATS[f].title })) })
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const asPhone = (v: unknown): string | null => { const d = normalizeWpPhone(String(v ?? '').trim().startsWith('+') ? String(v).trim() : `+${String(v ?? '').replace(/\D/g, '')}`); return d ? `+${d}` : null }

export async function handleButtons(key: string, input: { replyId?: string | null; text?: string | null }, contact: { name?: string | null; email?: string | null; phone?: string | null }, deps: JourneyDeps): Promise<Out[]> {
  const sess = await deps.getSession(key); const st = (sess?.state ?? {}) as Record<string, unknown>
  const id = BUILDER_START_IDS.includes(input.replyId ?? '') ? J.start : (input.replyId ?? '')
  if (id === J.cancel) { await deps.saveSession(key, { status: 'abandoned', step: 'cancelled' }); return [{ kind: 'text', body: 'No problem — message us anytime to book your free training.' }] }
  if (sess?.status === 'completed' && sess.result && id !== J.start) return [{ kind: 'text', body: `You are already booked. Reference ${String(sess.result.reference)}.` }]
  if (id === J.start || id === J.change) { await deps.saveSession(key, { status: 'open', step: 'format', state: {}, result: null }); return [formatPick(deps)] }
  if (id.startsWith(J.fmt)) {
    const f = id.slice(J.fmt.length); if (!isFormat(f) || !deps.programFor(f)) return [formatPick(deps)]
    const days = await liveDays(deps, f), keys = Object.keys(days).sort().slice(0, Math.max(3, Math.min(10, deps.maxDates ?? 10)))
    if (!keys.length) return [{ kind: 'text', body: 'No dates are open for this training right now. Please check back soon.' }]
    await deps.saveSession(key, { step: 'date', state: { format: f } })
    return [{ kind: 'list', header: 'Step 2 of 5', body: `${FORMATS[f].title} — pick a date`, button_label: 'Choose date', sections: [{ title: 'Available dates', rows: keys.map((k) => ({ id: J.date + k, title: fmtDay(k), description: `${days[k].length} time slot${days[k].length > 1 ? 's' : ''}` })) }] }]
  }
  const f = isFormat(st.format) ? st.format : null
  if (!f || sess?.status !== 'open') return [welcome()]
  const date = String(st.date ?? '')
  const state: Record<string, unknown> = { ...st }   // accumulates within this turn so chained prompts never drop earlier answers
  const save = (step: string, extra: Record<string, unknown>) => { Object.assign(state, extra); return deps.saveSession(key, { step, state: { ...state } }) }
  const askName = async (): Promise<Out[]> => {
    if (contact.name?.trim()) { await save('name', {}); return [{ kind: 'buttons', header: 'Step 4 of 5 · Your details', body: `Is this booking for *${contact.name.trim().slice(0, 60)}*?`, buttons: [{ id: J.nameOk, title: "Yes, that's me" }, { id: J.nameEdit, title: 'Use another name' }] }] }
    await save('await_name', {}); return [{ kind: 'text', body: 'Step 4 of 5 — please reply with your full name.' }]
  }
  const askEmail = async (): Promise<Out[]> => {
    if (contact.email) { await save('email', {}); return [{ kind: 'buttons', body: `Send your confirmation to *${contact.email}*?`, buttons: [{ id: J.emailOk, title: 'Yes, use this' }, { id: J.emailEdit, title: 'Use another email' }] }] }
    await save('await_email', {}); return [{ kind: 'text', body: 'Please reply with your email address.' }]
  }
  const askPhone = async (): Promise<Out[]> => {
    const p = asPhone(contact.phone)
    if (p) { await save('phone', {}); return [{ kind: 'buttons', body: `Use this WhatsApp number for your booking?\n${p}`, buttons: [{ id: J.phoneOk, title: 'Yes, use this' }, { id: J.phoneEdit, title: 'Use another number' }] }] }
    await save('await_phone', {}); return [{ kind: 'text', body: 'Please reply with your mobile number including country code, e.g. +91 98765 43210.' }]
  }
  const review = async (): Promise<Out[]> => {
    const s = state
    await deps.saveSession(key, { step: 'review', state: { ...state } })
    return [{ kind: 'buttons', header: 'Step 5 of 5 · Review', body: `${FORMATS[f].title}\n${fmtDay(date)} · ${fmtTime(String(s.time))} IST\n${String(s.name)}\n${String(s.email)}\n${String(s.phone)}\nFREE`, buttons: [{ id: J.ok, title: 'Confirm booking' }, { id: J.change, title: 'Start over' }, { id: J.cancel, title: 'Cancel' }] }]
  }
  if (id.startsWith(J.date)) {
    const d = id.slice(J.date.length), slots = (await liveDays(deps, f))[d]
    if (!slots?.length) return [{ kind: 'text', body: 'That date just filled up. Please choose another date.' }, formatPick(deps)]
    await deps.saveSession(key, { step: 'slot', state: { format: f, date: d } })
    return [{ kind: 'list', header: 'Step 3 of 5', body: `Times on ${fmtDay(d)}`, button_label: 'Choose time', sections: [{ title: 'Available times', rows: slots.slice(0, 10).map((s) => ({ id: J.slot + s.t, title: fmtTime(s.t), description: s.left <= 5 ? `${s.left} seats left` : 'Available' })) }] }]
  }
  if (id.startsWith(J.slot)) {
    const time = id.slice(J.slot.length)
    if (!(await liveDays(deps, f))[date]?.some((s) => s.t === time)) return [{ kind: 'text', body: 'That time was just taken — please pick another.' }]
    await save('name', { time }); return askName()
  }
  if (id === J.nameOk && contact.name?.trim()) { await save('email', { name: contact.name.trim().slice(0, 80) }); return askEmail() }
  if (id === J.nameEdit) { await save('await_name', {}); return [{ kind: 'text', body: 'Please reply with your full name.' }] }
  if (id === J.emailOk && contact.email) { await save('phone', { email: contact.email }); return askPhone() }
  if (id === J.emailEdit) { await save('await_email', {}); return [{ kind: 'text', body: 'Please reply with your email address.' }] }
  if (id === J.phoneOk) { const p = asPhone(contact.phone); if (p) { await save('review', { phone: p }); return review() } }
  if (id === J.phoneEdit) { await save('await_phone', {}); return [{ kind: 'text', body: 'Please reply with your mobile number including country code.' }] }
  if (input.text && sess?.step === 'await_name') {
    const n = input.text.trim()
    if (n.length < 2 || n.length > 80) return [{ kind: 'text', body: 'Please send your full name (2–80 characters).' }]
    await save('email', { name: n }); return askEmail()
  }
  if (input.text && sess?.step === 'await_email') {
    const e = input.text.trim()
    if (!EMAIL.test(e) || e.length > 200) return [{ kind: 'text', body: 'That email does not look right. Please send it again, e.g. name@example.com' }]
    await save('phone', { email: e }); return askPhone()
  }
  if (input.text && sess?.step === 'await_phone') {
    const p = asPhone(input.text)
    if (!p) return [{ kind: 'text', body: 'That number does not look right. Please include the country code, e.g. +91 98765 43210.' }]
    await save('review', { phone: p }); return review()
  }
  if (id === J.ok && sess?.step === 'review') {
    const time = String(st.time), name = String(st.name), email = String(st.email), phone = String(st.phone), pid = deps.programFor(f)!
    if (!name || !email || !phone) return askName()
    if (!(await liveDays(deps, f))[date]?.some((s) => s.t === time)) { await deps.saveSession(key, { step: 'slot' }); return [{ kind: 'text', body: 'Sorry, that time was just taken. Please choose another.' }, formatPick(deps)] }
    const res = await deps.book({ program: Number(pid) || pid, date, time, name, email, phone, notes: 'Booked via WhatsApp', website: '', payment: 'online' })
    if (!res.ok || res.id == null) return [{ kind: 'buttons', body: res.message && /slot|full|filled/i.test(res.message) ? 'Sorry, that time was just taken.' : 'We could not complete the booking. Please try again.', buttons: [{ id: J.ok, title: 'Retry' }, { id: J.change, title: 'Start over' }, { id: J.cancel, title: 'Cancel' }] }]
    if (res.order || (res.summary?.price ?? 0) > 0) return [{ kind: 'text', body: 'This program is not free. Please book on our website.' }]
    const wpId = String(res.id)
    const result = { reference: `TTC-${wpId}` }
    await deps.saveSession(key, { step: 'done', status: 'completed', result, wp_booking_id: wpId })
    try { await deps.onBooked({ wpId, format: f, sessionKey: key, journey: 'whatsapp_buttons', book: res, customer: { name, email, phone }, programId: pid, date, time }) } catch (e) { console.error('[ttc-journey] post-book sync failed', (e as Error).message) }
    return [{ kind: 'text', body: `✅ ${res.status === 'confirmed' ? 'Confirmed' : 'Received'} · FREE\n${FORMATS[f].title}\n${fmtDay(date)} · ${fmtTime(time)} IST\nReference: TTC-${wpId}\n${res.link ? `Join: ${res.link}` : (res.summary?.place ?? 'Joining details will follow.')}` }]
  }
  return [welcome()]
}

// ---------------- post-training follow-up replies ----------------
export type Interest = 'interested' | 'not_interested'
export function parseFollowupReply(replyId: string | null | undefined, text: string | null | undefined): { bookingId?: string; interest: Interest } | null {
  const m = /^ttcfu:([0-9a-f-]{36}):(yes|no)$/i.exec(replyId ?? '')
  if (m) return { bookingId: m[1], interest: m[2].toLowerCase() === 'yes' ? 'interested' : 'not_interested' }
  const t = (text ?? '').trim().toLowerCase()
  if (/^(yes|yes,? ?i'?m interested|i'?m interested|interested)\b/.test(t)) return { interest: 'interested' }
  if (/^(no|no,? thanks|not interested|maybe later)\b/.test(t)) return { interest: 'not_interested' }
  return null
}
