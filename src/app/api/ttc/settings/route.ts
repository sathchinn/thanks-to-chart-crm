import { NextResponse } from 'next/server'
import { ttcRoute } from '@/lib/ttc/route'
import { jsonBody, int, str, ValidationError } from '@/lib/ttc/validate'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { rpc } from '@/lib/ttc/rpc'

export const GET = ttcRoute('viewer', async (_r, ctx) => {
  await supabaseAdmin().rpc('ttc_settings_get', { p_account_id: ctx.accountId })
  const { data } = await ctx.supabase.from('ttc_settings').select('*').eq('account_id', ctx.accountId).maybeSingle()
  return NextResponse.json({ data })
})
// PUT: payment_mode cannot be changed (DB constraint forces 'test').
export const PUT = ttcRoute('admin', async (req, ctx) => {
  const b = await jsonBody(req)
  const p: Record<string, unknown> = {}
  if (b.trial_days !== undefined) p.trial_days = int(b.trial_days, 'trial_days', 1, 90)
  if (b.trial_reminder_days !== undefined) p.trial_reminder_days = int(b.trial_reminder_days, 'trial_reminder_days', 0, 30)
  if (b.min_notice_minutes !== undefined) p.min_notice_minutes = int(b.min_notice_minutes, 'min_notice_minutes', 0, 10080)
  if (b.max_days_ahead !== undefined) p.max_days_ahead = int(b.max_days_ahead, 'max_days_ahead', 1, 365)
  for (const k of ['trial_auto_approve', 'payments_enabled'] as const) if (b[k] !== undefined) { if (typeof b[k] !== 'boolean') throw new ValidationError(`${k} must be boolean`); p[k] = b[k] }
  if (b.timezone !== undefined) {
    const tz = str(b.timezone, 'timezone', 64)
    try { new Intl.DateTimeFormat('en', { timeZone: tz }) } catch { throw new ValidationError('unknown timezone') }
    p.timezone = tz
  }
  if (!Object.keys(p).length) throw new ValidationError('nothing to update')
  await rpc('ttc_settings_get', { p_account_id: ctx.accountId }).catch(() => null)
  const { error } = await supabaseAdmin().from('ttc_settings').update({ ...p, updated_at: new Date().toISOString() }).eq('account_id', ctx.accountId)
  if (error) throw new Error('database_error')
  return NextResponse.json({ data: p })
}, { writesPerMinute: 20 })
