import { NextResponse } from 'next/server'
import { ttcRoute } from '@/lib/ttc/route'
import { isoDate } from '@/lib/ttc/validate'

// GET /api/ttc/metrics?from=&to=  — real database-backed dashboard counts (RLS-scoped).
// A metric the caller's role cannot read is null (never a fake 0).
type Q = PromiseLike<{ count: number | null; error: unknown }>
const cnt = async (q: Q): Promise<number | null> => {
  const { count, error } = await q
  return error ? null : (count ?? 0)
}
const H = { count: 'exact', head: true } as const

export const GET = ttcRoute('viewer', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const now = new Date()
  const from = sp.has('from') ? isoDate(sp.get('from'), 'from') : new Date(now.getTime() - 7 * 864e5).toISOString()
  const to = sp.has('to') ? isoDate(sp.get('to'), 'to') : now.toISOString()
  const a = ctx.accountId, db = ctx.supabase
  const in3d = new Date(now.getTime() + 3 * 864e5).toISOString()
  const trials = () => db.from('ttc_trial').select('id', H).eq('account_id', a).is('superseded_by', null)

  const [people, newInRange, pendingTrials, activeTrials, expiringTrials, bookings, unreadChats, failedMessages,
    accessRemoved, duplicates, openTasks, paidPayments, paidRows] = await Promise.all([
    cnt(db.from('ttc_person').select('id', H).eq('account_id', a).eq('status', 'active')),
    cnt(db.from('ttc_person').select('id', H).eq('account_id', a).gte('created_at', from).lt('created_at', to)),
    cnt(trials().in('access_status', ['pending', 'under_review', 'approved'])),
    cnt(trials().eq('access_status', 'active')),
    cnt(trials().eq('access_status', 'active').gte('expires_at', now.toISOString()).lte('expires_at', in3d)),
    cnt(db.from('ttc_booking').select('id', H).eq('account_id', a).gte('starts_at', from).lt('starts_at', to)),
    cnt(db.from('conversations').select('id', H).eq('account_id', a).gt('unread_count', 0)),
    cnt(db.from('messages').select('id, conversations!inner(account_id)', H).eq('conversations.account_id', a)
      .eq('status', 'failed').gte('created_at', from).lt('created_at', to)),
    cnt(db.from('ttc_access_grant').select('id', H).eq('account_id', a).in('status', ['revoked', 'expired'])),
    cnt(db.from('ttc_duplicate_review').select('id', H).eq('account_id', a).eq('status', 'open')),
    cnt(db.from('ttc_action_item').select('id', H).eq('account_id', a).eq('status', 'open')),
    cnt(db.from('ttc_payment').select('id', H).eq('account_id', a).eq('status', 'paid').gte('paid_at', from).lt('paid_at', to)),
    // Paid subscribers = distinct people with ≥1 paid payment (admin-readable table; null if denied).
    db.from('ttc_payment').select('person_id').eq('account_id', a).in('status', ['paid', 'partially_refunded']).not('person_id', 'is', null).limit(5000),
  ])
  const paidSubscribers = paidRows.error ? null : new Set((paidRows.data ?? []).map((r) => r.person_id as string)).size
  return NextResponse.json({ data: { range: { from, to }, people, newInRange, pendingTrials, activeTrials, expiringTrials,
    bookings, unreadChats, failedMessages, accessRemoved, duplicates, openTasks, paidPayments, paidSubscribers } })
})
