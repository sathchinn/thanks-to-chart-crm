import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handleFlow, handleButtons, parseFollowupReply, validateDetails, isJourneyReply, J, type JourneyDeps, type Session, type BookResult, type Slots } from './wa-journey.ts'

function mk(opts: { slotsLeft?: number; bookRes?: BookResult } = {}) {
  const sessions = new Map<string, Session>(); const booked: Record<string, unknown>[] = []; const onBooked: unknown[] = []
  const now = new Date('2026-12-01T05:00:00Z'); let left = opts.slotsLeft ?? 10
  const deps: JourneyDeps = {
    programFor: (f) => (f === 'online' ? '7' : f === 'workshop' ? '9' : null), now: () => now, windowDays: 30,
    availability: async (_p, m): Promise<Slots> => (m === '2026-12' ? { '2026-12-05': [{ t: '10:00', left }, { t: '11:00', left: 0 }], '2026-12-06': [] } : {}),
    book: async (b) => { booked.push(b); return opts.bookRes ?? { ok: true, id: 321, status: 'confirmed', summary: { price: 0 } } },
    getSession: async (k) => sessions.get(k) ?? null,
    saveSession: async (k, p) => { const o = sessions.get(k) ?? { step: 'start', state: {}, status: 'open', result: null, expires_at: '2026-12-02T00:00:00Z' }; sessions.set(k, { ...o, ...p, state: p.state ?? o.state } as Session) },
    onBooked: async (i) => { onBooked.push(i) },
  }
  return { deps, sessions, booked, onBooked, setLeft: (n: number) => { left = n } }
}
const T = 'tok-12345678'
test('flow: full happy path books through WordPress once, tags journey, replays safely', async () => {
  const { deps, booked, onBooked } = mk()
  assert.equal((await handleFlow({ action: 'INIT', flow_token: T }, deps)).body.screen, 'FORMAT')
  const dt = await handleFlow({ action: 'data_exchange', flow_token: T, data: { action: 'select_format', format: 'online' } }, deps)
  assert.equal(dt.body.screen, 'DATE'); assert.equal((dt.body.data as { min_date: string }).min_date, '2026-12-05')
  const sl = await handleFlow({ action: 'data_exchange', flow_token: T, data: { action: 'select_date', date: '2026-12-05' } }, deps)
  assert.deepEqual((sl.body.data as { slots: { id: string }[] }).slots.map((s) => s.id), ['10:00']) // full slot hidden
  assert.equal((await handleFlow({ action: 'data_exchange', flow_token: T, data: { action: 'select_slot', time: '10:00' } }, deps)).body.screen, 'DETAILS')
  const rv = await handleFlow({ action: 'data_exchange', flow_token: T, data: { action: 'submit_details', name: 'Asha K', email: 'a@x.com', phone: '9876543210' } }, deps)
  assert.equal(rv.body.screen, 'REVIEW')
  const ok1 = await handleFlow({ action: 'data_exchange', flow_token: T, data: { action: 'confirm' } }, deps)
  const dbl = await handleFlow({ action: 'data_exchange', flow_token: T, data: { action: 'confirm' } }, deps)
  assert.equal(ok1.body.screen, 'SUCCESS'); assert.equal(dbl.body.screen, 'SUCCESS')
  assert.equal(booked.length, 1); assert.equal(onBooked.length, 1)
  assert.equal((booked[0] as { phone: string }).phone, '+919876543210')
  assert.equal((ok1.body.data as { reference: string }).reference, 'TTC-321')
})
test('flow: slot taken at confirm returns to slot selection, no booking', async () => {
  const { deps, booked, setLeft } = mk()
  await handleFlow({ action: 'INIT', flow_token: T }, deps)
  for (const d of [{ action: 'select_format', format: 'online' }, { action: 'select_date', date: '2026-12-05' }, { action: 'select_slot', time: '10:00' }, { action: 'submit_details', name: 'Asha K', email: 'a@x.com', phone: '9876543210' }])
    await handleFlow({ action: 'data_exchange', flow_token: T, data: d }, deps)
  setLeft(0)
  const r = await handleFlow({ action: 'data_exchange', flow_token: T, data: { action: 'confirm' } }, deps)
  assert.notEqual(r.body.screen, 'SUCCESS'); assert.equal(booked.length, 0) // nothing left: back to selection with a message
})
test('flow: validation errors, missing/expired token, ping, paid program refused', async () => {
  const { deps } = mk()
  assert.equal((await handleFlow({ action: 'ping' }, deps)).status, 200)
  assert.equal((await handleFlow({ action: 'INIT' }, deps)).status, 427)
  const v = validateDetails({ name: 'A', email: 'bad', phone: '123' }); assert.equal(v.ok, false); assert.equal(Object.keys(v.errors).length, 3)
  const paid = mk({ bookRes: { ok: true, id: 5, order: { id: 'o' } } })
  await handleFlow({ action: 'INIT', flow_token: T }, paid.deps)
  for (const d of [{ action: 'select_format', format: 'workshop' }, { action: 'select_date', date: '2026-12-05' }, { action: 'select_slot', time: '10:00' }, { action: 'submit_details', name: 'Asha K', email: 'a@x.com', phone: '9876543210' }])
    await handleFlow({ action: 'data_exchange', flow_token: T, data: d }, paid.deps)
  const r = await handleFlow({ action: 'data_exchange', flow_token: T, data: { action: 'confirm' } }, paid.deps)
  assert.equal(r.body.screen, 'REVIEW'); assert.match(String((r.body.data as { error_message: string }).error_message), /not free/)
  paid.sessions.get(T)!.expires_at = '2020-01-01T00:00:00Z'
  assert.equal((await handleFlow({ action: 'data_exchange', flow_token: T, data: {} }, paid.deps)).status, 427)
})
test('buttons journey: builder id starts it; collects name, email, phone; summary; books once via WordPress', async () => {
  const { deps, booked, onBooked } = mk(); const K = 'btn:c1'; const c = { name: 'Ravi', email: null, phone: '919876543210' }
  const kinds = async (i: { replyId?: string; text?: string }) => (await handleButtons(K, i, c, deps))
  assert.equal((await kinds({ replyId: 'ttc_book_whatsapp' }))[0].kind, 'buttons')            // builder-typeable id
  assert.equal((await kinds({ replyId: J.fmt + 'online' }))[0].kind, 'list')                   // dates from WordPress
  const slots = await kinds({ replyId: J.date + '2026-12-05' }); assert.equal(slots[0].kind, 'list')
  assert.equal(((slots[0] as { sections: { rows: unknown[] }[] }).sections[0].rows).length, 1) // full slot hidden
  assert.match((await kinds({ replyId: J.slot + '10:00' }))[0].kind, /buttons/)                // name prefilled -> confirm
  assert.equal((await kinds({ replyId: J.nameEdit }))[0].kind, 'text')
  assert.equal((await kinds({ text: 'x' }))[0].kind, 'text')                                    // too short, re-asked
  assert.equal((await kinds({ text: 'Ravi Kumar' }))[0].kind, 'text')                           // -> asks email
  assert.equal((await kinds({ text: 'nope' }))[0].kind, 'text')
  assert.equal((await kinds({ text: 'r@x.com' }))[0].kind, 'buttons')                           // -> phone confirm
  const rv = await kinds({ replyId: J.phoneOk }); assert.match((rv[0] as { body: string }).body, /Ravi Kumar[\s\S]*r@x.com[\s\S]*\+919876543210/)
  const done = await kinds({ replyId: J.ok }); assert.match((done[0] as { body: string }).body, /TTC-321/)
  await kinds({ replyId: J.ok }); assert.equal(booked.length, 1); assert.equal(onBooked.length, 1)
  assert.deepEqual({ n: (booked[0] as { name: string }).name, p: (booked[0] as { phone: string }).phone }, { n: 'Ravi Kumar', p: '+919876543210' })
  assert.equal(isJourneyReply('ttc_book_whatsapp'), true); assert.equal(isJourneyReply('book_website'), false)
})
test('buttons journey: slot taken at confirm -> no booking; other-number path validates', async () => {
  const { deps, booked, setLeft } = mk(); const K = 'btn:c2'; const c = { name: 'A B', email: 'a@x.com', phone: null }
  for (const i of [{ replyId: J.start }, { replyId: J.fmt + 'workshop' }, { replyId: J.date + '2026-12-05' }, { replyId: J.slot + '10:00' }, { replyId: J.nameOk }, { replyId: J.emailOk }])
    await handleButtons(K, i, c, deps)
  assert.match(String(((await handleButtons(K, { text: '123' }, c, deps))[0] as { body: string }).body), /country code/)
  await handleButtons(K, { text: '9876543210' }, c, deps)
  setLeft(0)
  const r = await handleButtons(K, { replyId: J.ok }, c, deps)
  assert.equal(booked.length, 0); assert.match(JSON.stringify(r), /just taken/)
})
test('follow-up reply parsing', () => {
  assert.deepEqual(parseFollowupReply('ttcfu:123e4567-e89b-12d3-a456-426614174000:yes', null), { bookingId: '123e4567-e89b-12d3-a456-426614174000', interest: 'interested' })
  assert.equal(parseFollowupReply(null, "Yes, I'm interested")?.interest, 'interested')
  assert.equal(parseFollowupReply(null, 'Not interested')?.interest, 'not_interested')
  assert.equal(parseFollowupReply(null, 'what time?'), null)
})
