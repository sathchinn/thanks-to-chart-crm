import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

/** Operator visibility: inbox backlog + dead letters + uncertain sends. Cron-secret protected. */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) return NextResponse.json({ error: 'not configured' }, { status: 503 })
  const a = Buffer.from(request.headers.get('x-cron-secret') ?? '')
  const b = Buffer.from(expected)
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
  const { data: inbound, error } = await db.rpc('inbound_queue_stats')
  const { count: uncertain } = await db
    .from('wa_outbound_intents')
    .select('id', { count: 'exact', head: true })
    .eq('state', 'uncertain')
  if (error) return NextResponse.json({ error: 'stats failed' }, { status: 500 })
  return NextResponse.json({ inbound, outbound_uncertain: uncertain ?? 0 })
}
