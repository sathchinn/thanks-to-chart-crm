// Splits one Meta webhook payload into one durable event per message,
// per status and per template/other change. Pure; no I/O.
import { createHash } from 'node:crypto'

export type InboundEventKind = 'message' | 'status' | 'template' | 'other'

export interface InboundEventInsert {
  event_key: string
  kind: InboundEventKind
  waba_id: string | null
  phone_number_id: string | null
  payload: Record<string, unknown>
}

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null)

function hashJson(v: unknown): string {
  return createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 32)
}

/** Pick the contact that belongs to this message (by wa_id / user_id), else the first. */
function contactFor(message: Json, contacts: unknown): Json | null {
  if (!Array.isArray(contacts)) return null
  const list = contacts.filter(isObj)
  const from = str(message.from)
  const uid = str(message.user_id) ?? str(message.from_user_id)
  return (
    list.find((c) => (from && c.wa_id === from) || (uid && c.user_id === uid)) ??
    list[0] ??
    null
  )
}

export function splitWebhookPayload(body: unknown): InboundEventInsert[] {
  const out: InboundEventInsert[] = []
  if (!isObj(body) || !Array.isArray(body.entry)) return out

  for (const entry of body.entry) {
    if (!isObj(entry) || !Array.isArray(entry.changes)) continue
    const wabaId = str(entry.id)
    for (const change of entry.changes) {
      if (!isObj(change)) continue
      const field = str(change.field) ?? 'messages'
      const value = isObj(change.value) ? change.value : {}
      const metadata = isObj(value.metadata) ? value.metadata : {}
      const phoneNumberId = str(metadata.phone_number_id)
      const base = {
        waba_id: wabaId,
        phone_number_id: phoneNumberId,
      }

      if (field !== 'messages') {
        out.push({
          ...base,
          kind: field.includes('template') ? 'template' : 'other',
          event_key: `change:${field}:${hashJson({ wabaId, change })}`,
          payload: { entry_id: wabaId, field, value },
        })
        continue
      }

      const common = {
        entry_id: wabaId,
        field,
        messaging_product: value.messaging_product ?? 'whatsapp',
        metadata,
      }

      if (Array.isArray(value.messages)) {
        for (const m of value.messages) {
          if (!isObj(m)) continue
          const id = str(m.id)
          if (!id) continue
          const contact = contactFor(m, value.contacts)
          out.push({
            ...base,
            kind: 'message',
            event_key: `msg:${id}`,
            payload: { ...common, contact, item: m },
          })
        }
      }
      if (Array.isArray(value.statuses)) {
        for (const s of value.statuses) {
          if (!isObj(s)) continue
          const id = str(s.id)
          if (!id) continue
          // A message legitimately has several statuses (sent/delivered/read).
          out.push({
            ...base,
            kind: 'status',
            event_key: `status:${id}:${String(s.status)}:${String(s.timestamp ?? '')}`,
            payload: { ...common, item: s },
          })
        }
      }
    }
  }
  return out
}

/** Rebuild the single-item webhook body the existing processor understands. */
export function buildProcessingBody(ev: {
  kind: InboundEventKind
  payload: Record<string, unknown>
}): { entry: unknown[] } {
  const p = ev.payload
  const entryId = p.entry_id ?? ''
  if (ev.kind === 'template' || ev.kind === 'other') {
    return { entry: [{ id: entryId, changes: [{ field: p.field, value: p.value }] }] }
  }
  const value: Json = {
    messaging_product: p.messaging_product ?? 'whatsapp',
    metadata: p.metadata ?? {},
  }
  if (ev.kind === 'message') {
    value.messages = [p.item]
    value.contacts = p.contact ? [p.contact] : []
  } else {
    value.statuses = [p.item]
  }
  return { entry: [{ id: entryId, changes: [{ field: p.field ?? 'messages', value }] }] }
}
