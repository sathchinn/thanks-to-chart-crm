import { NextResponse } from 'next/server'
import { verifyMetaWebhookSignature } from '@/lib/whatsapp/webhook-signature'
import { decryptFlowRequest, encryptFlowResponse, FlowCryptoError } from '@/lib/ttc/flow-crypto'
import { handleFlow, type FlowReq } from '@/lib/ttc/wa-journey'
import { journeyDeps, journeyEnabled } from '@/lib/ttc/wa-journey-server'

export const maxDuration = 30
// Meta WhatsApp Flows data-exchange endpoint (free training booking). Order: signature -> decrypt -> handle -> encrypt.
// Env: META_APP_SECRET, TTC_FLOW_PRIVATE_KEY(+_PASSPHRASE), TTC_ACCOUNT_ID, TTC_WP_REST_BASE, TTC_WP_PROGRAMS, TTC_JOURNEY_ENABLED.
export async function POST(request: Request) {
  const raw = await request.text()
  if (!verifyMetaWebhookSignature(raw, request.headers.get('x-hub-signature-256'))) return new NextResponse('invalid signature', { status: 432 })
  let body: unknown; try { body = JSON.parse(raw) } catch { return new NextResponse('bad request', { status: 400 }) }
  let dec: ReturnType<typeof decryptFlowRequest>
  try { dec = decryptFlowRequest(body, process.env.TTC_FLOW_PRIVATE_KEY, process.env.TTC_FLOW_PRIVATE_KEY_PASSPHRASE) }
  catch (e) { const s = e instanceof FlowCryptoError ? e.httpStatus : 500; return new NextResponse('cannot process request', { status: s }) }
  const accountId = process.env.TTC_ACCOUNT_ID
  const p = dec.payload as unknown as FlowReq
  const reply = (status: number, out: unknown) => status === 200 ? new NextResponse(encryptFlowResponse(out, dec.aesKey, dec.iv), { status: 200, headers: { 'content-type': 'text/plain' } }) : NextResponse.json(out, { status })
  if (p.action === 'ping') return reply(200, { data: { status: 'active' } })
  if (!accountId || !journeyEnabled()) return reply(200, { screen: 'FORMAT', data: { error_message: 'Booking on WhatsApp is not available right now. Please book on our website.' } })
  const r = await handleFlow(p, journeyDeps(accountId))
  return reply(r.status, r.body)
}
