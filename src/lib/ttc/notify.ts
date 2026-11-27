// Outbox dispatcher: turns ttc_event_outbox rows into WhatsApp sends through the
// centralized outbound transport (engineSendText/Template -> sendWhatsApp ->
// ledger + STOP + 24h + approved-template policy). No Meta calls here.
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { engineSendTemplate, engineSendText } from '@/lib/automations/meta-send'
import { dispatchOutboxRow, type NotifyConfig, type NotifyDeps, type OutboxRow } from './notify-core'

export * from './notify-core'

export function productionDeps(): NotifyDeps {
  const db = supabaseAdmin()
  return {
    sendText: engineSendText,
    sendTemplate: engineSendTemplate,
    async loadConfig(accountId, eventType) {
      const { data } = await db.from('ttc_notification_config').select('enabled, template_name, language, body_text, param_keys')
        .eq('account_id', accountId).eq('event_type', eventType).maybeSingle()
      return (data as NotifyConfig | null) ?? null
    },
    async resolveConversation(accountId, contactId) {
      const { data } = await db.from('conversations').select('id, user_id').eq('account_id', accountId).eq('contact_id', contactId)
        .order('created_at', { ascending: true }).limit(1)
      const c = data?.[0]
      return c ? { conversationId: c.id as string, ownerUserId: c.user_id as string } : null
    },
  }
}

const MAX_ATTEMPTS = 5
/** Drain due outbox rows (cron). Claims by flipping next_attempt_at so concurrent runs skip them. */
export async function drainOutbox(limit = 25, deps: NotifyDeps = productionDeps()): Promise<{ sent: number; skipped: number; failed: number; retried: number }> {
  const db = supabaseAdmin()
  const out = { sent: 0, skipped: 0, failed: 0, retried: 0 }
  const { data: due, error } = await db.from('ttc_event_outbox').select('*').eq('state', 'pending')
    .lte('next_attempt_at', new Date().toISOString()).order('next_attempt_at').limit(limit)
  if (error) throw new Error(`outbox read failed: ${error.message}`)
  for (const row of (due ?? []) as OutboxRow[]) {
    // Lease: only the run that moves next_attempt_at forward processes the row.
    const lease = new Date(Date.now() + 5 * 60_000).toISOString()
    const { data: claimed } = await db.from('ttc_event_outbox').update({ next_attempt_at: lease, attempts: row.attempts + 1 })
      .eq('id', row.id).eq('state', 'pending').eq('attempts', row.attempts).select('id')
    if (!claimed?.length) continue
    const r = await dispatchOutboxRow(row, deps)
    if (r.state === 'retry' && row.attempts + 1 >= MAX_ATTEMPTS) r.state = 'failed'
    if (r.state === 'retry') {
      await db.from('ttc_event_outbox').update({ last_error: r.error, next_attempt_at: new Date(Date.now() + 2 ** row.attempts * 60_000).toISOString() }).eq('id', row.id)
      out.retried++
    } else {
      await db.from('ttc_event_outbox').update({ state: r.state, last_error: r.error ?? null, completed_at: new Date().toISOString() }).eq('id', row.id)
      out[r.state === 'sent' ? 'sent' : r.state === 'skipped' ? 'skipped' : 'failed']++
      if (r.state === 'failed') {
        await db.rpc('ttc_action_open', { p_account_id: row.account_id, p_type: 'follow_up', p_priority: 'high', p_subject_type: row.subject_type,
          p_subject_id: row.subject_id, p_title: `Notification "${row.event_type}" could not be sent`, p_detail: { error: r.error },
          p_dedupe_key: `outbox:${row.id}`, p_due_at: null, p_person_id: null })
      }
    }
  }
  return out
}
