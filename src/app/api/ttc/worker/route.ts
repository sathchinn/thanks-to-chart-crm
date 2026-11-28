import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { drainOutbox } from '@/lib/ttc/notify'
import { autoStageAccount } from '@/lib/ttc/pipeline'

export const maxDuration = 60
function authorized(request: Request): boolean {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) return false
  const a = Buffer.from(request.headers.get('x-cron-secret') ?? ''); const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
// Cron: expire trials/access, queue reminders, payment reconciliation sweep, then drain the notification outbox.
export async function GET(request: Request) {
  if (!process.env.AUTOMATION_CRON_SECRET) return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  if (!authorized(request)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const db = supabaseAdmin()
  try {
    const trials = await db.rpc('ttc_process_trials', { p_account_id: null })
    const sweep = await db.rpc('ttc_payment_reconcile_sweep', { p_account_id: null, p_stale_hours: 24 })
    if (trials.error || sweep.error) throw new Error('maintenance failed')
    const outbox = await drainOutbox(25)
    // Hybrid pipeline: automatic stage moves from verified events (SQL enforces locks / forward-only).
    const { data: pls } = await db.from('pipelines').select('account_id').eq('is_ttc', true).limit(50)
    let staged = 0
    for (const p of pls ?? []) staged += (await autoStageAccount(db, p.account_id as string, 100)).moved
    return NextResponse.json({ ok: true, trials: trials.data, payment_sweep_items: sweep.data, outbox, pipeline_moves: staged })
  } catch (e) {
    console.error('[ttc-worker] failed:', (e as Error).message)
    return NextResponse.json({ ok: false, error: 'worker failed' }, { status: 500 })
  }
}
