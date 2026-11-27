import { NextResponse } from 'next/server'
import { ttcRoute, errorJson } from '@/lib/ttc/route'
import { int, jsonBody, optStr, str, ValidationError } from '@/lib/ttc/validate'
import { supabaseAdmin } from '@/lib/flows/admin-client'

// Configuration: booking types, business hours, closures. admin+.
export const GET = ttcRoute('viewer', async (_r, ctx) => {
  const [types, hours, ex] = await Promise.all([
    ctx.supabase.from('ttc_booking_type').select('*').eq('account_id', ctx.accountId).order('key'),
    ctx.supabase.from('ttc_business_hours').select('*').eq('account_id', ctx.accountId).order('weekday').order('start_time'),
    ctx.supabase.from('ttc_availability_exception').select('*').eq('account_id', ctx.accountId).gte('on_date', new Date().toISOString().slice(0, 10)).order('on_date') ])
  return NextResponse.json({ data: { types: types.data, business_hours: hours.data, exceptions: ex.data } })
})

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
export const PUT = ttcRoute('admin', async (req, ctx) => {
  const b = await jsonBody(req)
  const db = supabaseAdmin()
  if (b.type) {
    const t = b.type as Record<string, unknown>
    const row = { account_id: ctx.accountId, key: str(t.key, 'type.key', 30), name: str(t.name, 'type.name', 80),
      duration_minutes: int(t.duration_minutes, 'duration_minutes', 5, 480), buffer_minutes: int(t.buffer_minutes ?? 0, 'buffer_minutes', 0, 240),
      slot_step_minutes: int(t.slot_step_minutes ?? 30, 'slot_step_minutes', 5, 240), active: t.active !== false,
      requires_payment: t.requires_payment === true,
      price_minor: t.price_minor == null ? null : int(t.price_minor, 'price_minor', 0, 1e9), currency: optStr(t.currency, 'currency', 3) }
    const { error } = await db.from('ttc_booking_type').upsert(row, { onConflict: 'account_id,key' })
    if (error) return errorJson('invalid_request', 'Booking type rejected (check key format / currency)', 422)
  }
  if (b.business_hours) {
    if (!Array.isArray(b.business_hours) || b.business_hours.length > 50) throw new ValidationError('business_hours must be an array')
    const rows = (b.business_hours as Record<string, unknown>[]).map((h) => {
      const s = str(h.start_time, 'start_time', 5); const e = str(h.end_time, 'end_time', 5)
      if (!TIME.test(s) || !TIME.test(e) || e <= s) throw new ValidationError('times must be HH:MM with end after start')
      return { account_id: ctx.accountId, weekday: int(h.weekday, 'weekday', 0, 6), start_time: s, end_time: e }
    })
    // Replace atomically enough for config: delete then insert; bookings are unaffected.
    const del = await db.from('ttc_business_hours').delete().eq('account_id', ctx.accountId)
    if (del.error) throw new Error('database_error')
    if (rows.length) { const ins = await db.from('ttc_business_hours').insert(rows); if (ins.error) return errorJson('invalid_request', 'Overlapping or invalid hours', 422) }
  }
  if (b.exception) {
    const x = b.exception as Record<string, unknown>
    const closed = x.closed !== false
    const row = { account_id: ctx.accountId, on_date: str(x.on_date, 'on_date', 10), closed, reason: optStr(x.reason, 'reason', 200),
      start_time: closed ? null : str(x.start_time, 'start_time', 5), end_time: closed ? null : str(x.end_time, 'end_time', 5) }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.on_date)) throw new ValidationError('on_date must be YYYY-MM-DD')
    const { error } = await db.from('ttc_availability_exception').upsert(row, { onConflict: 'account_id,on_date' })
    if (error) return errorJson('invalid_request', 'Exception rejected', 422)
  }
  return NextResponse.json({ data: { ok: true } })
}, { writesPerMinute: 20 })
