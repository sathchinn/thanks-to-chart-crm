import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { drainInbound } from '@/lib/inbound/worker'
import { processInboundEvent } from '@/lib/whatsapp/inbound-processor'

export const maxDuration = 60

function authorized(request: Request): boolean {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) return false
  const a = Buffer.from(request.headers.get('x-cron-secret') ?? '')
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Inbox worker (cron). Safe to run repeatedly and concurrently: events are
 * claimed atomically with a lease. Also marks sends stuck in 'sending' as
 * 'uncertain' (never auto-resent).
 */
export async function GET(request: Request) {
  if (!process.env.AUTOMATION_CRON_SECRET) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  if (!authorized(request)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
  try {
    const result = await drainInbound(db, processInboundEvent, { batchSize: 50 })
    const { data: expired } = await db.rpc('expire_stale_sending_intents', { p_older_than_seconds: 300 })
    return NextResponse.json({ ok: true, ...result, sends_marked_uncertain: expired ?? 0 })
  } catch (error) {
    console.error('[inbound-worker] failed:', (error as Error).message)
    return NextResponse.json({ ok: false, error: 'worker failed' }, { status: 500 })
  }
}
