// Browser helper for the inbox. If the outcome of a send is unknown, sending
// the same content again reuses the request id so the server cannot send it twice.
const pending = new Map<string, string>()
const OUTCOME_UNKNOWN = new Set(['send_uncertain', 'db_error'])

export async function postWhatsAppSend(body: Record<string, unknown>): Promise<Response> {
  const signature = JSON.stringify(body)
  const requestId = pending.get(signature) ?? crypto.randomUUID()
  pending.set(signature, requestId)
  // A thrown fetch keeps the id: the server may have sent the message.
  const res = await fetch('/api/whatsapp/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, client_request_id: requestId }),
  })
  const payload = res.ok ? null : await res.clone().json().catch(() => null)
  const outcomeUnknown =
    !res.ok && (payload?.code ? OUTCOME_UNKNOWN.has(payload.code) : res.status >= 500)
  if (!outcomeUnknown) pending.delete(signature)
  return res
}
