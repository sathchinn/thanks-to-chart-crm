import { NextResponse } from 'next/server'
import { ttcRoute, errorJson } from '@/lib/ttc/route'
import { jsonBody, oneOf, optStr, pageParams, str, uuid } from '@/lib/ttc/validate'
import { supabaseAdmin } from '@/lib/flows/admin-client'

const TYPES = ['image', 'video', 'document', 'audio'] as const
export const GET = ttcRoute('viewer', async (req, ctx) => {
  const sp = new URL(req.url).searchParams
  const { limit, offset } = pageParams(sp, 50)
  const search = (sp.get('q') ?? '').trim().replace(/[%,()"\\]/g, '').slice(0, 60)
  let q = ctx.supabase.from('ttc_message_library').select('*', { count: 'exact' }).eq('account_id', ctx.accountId).order('title').range(offset, offset + limit - 1)
  if (search) q = q.or(`title.ilike.%${search}%,body.ilike.%${search}%`)
  const { data, count, error } = await q
  if (error) throw new Error('database_error')
  return NextResponse.json({ data, page: { limit, offset, total: count ?? 0 } })
})
async function fields(req: Request) {
  const b = await jsonBody(req)
  const url = optStr(b.attachment_url, 'attachment_url', 1000)
  if (url && !/^https:\/\//i.test(url)) throw new (await import('@/lib/ttc/validate')).ValidationError('attachment_url must be https')
  return { title: str(b.title, 'title', 100), body: str(b.body, 'body', 4096), attachment_url: url,
    attachment_type: url ? oneOf(b.attachment_type, 'attachment_type', TYPES) : null, attachment_name: url ? optStr(b.attachment_name, 'attachment_name', 200) : null }
}
export const POST = ttcRoute('agent', async (req, ctx) => {
  const { data, error } = await supabaseAdmin().from('ttc_message_library').insert({ ...(await fields(req)), account_id: ctx.accountId, created_by: ctx.userId }).select('id').single()
  if (error) return error.code === '23505' ? errorJson('conflict', 'A message with this title already exists', 409) : errorJson('database_error', 'Could not save message', 500)
  return NextResponse.json({ data: { id: data.id } }, { status: 201 })
})
export const PATCH = ttcRoute('agent', async (req, ctx) => {
  const id = uuid(new URL(req.url).searchParams.get('id'), 'id')
  const { data, error } = await supabaseAdmin().from('ttc_message_library').update({ ...(await fields(req)), updated_at: new Date().toISOString() }).eq('id', id).eq('account_id', ctx.accountId).select('id')
  if (error) return error.code === '23505' ? errorJson('conflict', 'A message with this title already exists', 409) : errorJson('database_error', 'Could not save message', 500)
  return data?.length ? NextResponse.json({ data: { id } }) : errorJson('not_found', 'Message not found', 404)
})
export const DELETE = ttcRoute('agent', async (req, ctx) => {
  const id = uuid(new URL(req.url).searchParams.get('id'), 'id')
  const { count, error } = await supabaseAdmin().from('ttc_message_library').delete({ count: 'exact' }).eq('id', id).eq('account_id', ctx.accountId)
  if (error) throw new Error('database_error')
  return count ? NextResponse.json({ data: { deleted: true } }) : errorJson('not_found', 'Message not found', 404)
})
