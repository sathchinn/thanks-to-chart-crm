import { NextResponse } from 'next/server'
import { ttcRoute } from '@/lib/ttc/route'
import { autoStageAccount } from '@/lib/ttc/pipeline'
import { supabaseAdmin } from '@/lib/flows/admin-client'

// POST: apply automatic stage transitions from verified business events (never overrides manual locks).
export const POST = ttcRoute('agent', async (_req, ctx) =>
  NextResponse.json({ data: await autoStageAccount(supabaseAdmin(), ctx.accountId) }), { writesPerMinute: 6 })
