// Pure outbox dispatch logic (no I/O imports) so it is unit-testable under the node runner.
import { SendBlockedError, SendUncertainError } from '../outbound/transport-core.ts'

export interface SendBase {
  idempotency: { scope: 'ttc_event'; scopeId: string; step: string; strictContent?: boolean }
  accountId: string; userId: string; conversationId: string; contactId: string
}
export interface OutboxRow {
  id: string; account_id: string; event_type: string; contact_id: string | null
  subject_type: string; subject_id: string; payload: Record<string, unknown>; idempotency_key: string; attempts: number
}
export interface NotifyConfig {
  enabled: boolean; template_name: string | null; language: string; body_text: string | null; param_keys: string[]
}
export type DispatchOutcome = { state: 'sent' | 'skipped' | 'failed' | 'retry'; error?: string }

/** Replace {{name}} placeholders; unknown keys render empty. Pure. */
export function renderBody(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_m, k: string) => vars[k] ?? '')
}
export function eventVars(row: Pick<OutboxRow, 'payload' | 'event_type'>): Record<string, string> {
  const v: Record<string, string> = {}
  for (const [k, val] of Object.entries(row.payload)) if (typeof val === 'string' || typeof val === 'number') v[k] = String(val)
  return v
}

export interface NotifyDeps {
  loadConfig(accountId: string, eventType: string): Promise<NotifyConfig | null>
  resolveConversation(accountId: string, contactId: string): Promise<{ conversationId: string; ownerUserId: string } | null>
  sendText(a: SendBase & { text: string }): Promise<unknown>
  sendTemplate(a: SendBase & { templateName: string; language?: string; params?: string[] }): Promise<unknown>
}

export async function dispatchOutboxRow(row: OutboxRow, deps: NotifyDeps): Promise<DispatchOutcome> {
  const cfg = await deps.loadConfig(row.account_id, row.event_type)
  if (!cfg || !cfg.enabled) return { state: 'skipped', error: 'notification not configured' }
  if (!row.contact_id) return { state: 'skipped', error: 'person has no linked WhatsApp contact' }
  const conv = await deps.resolveConversation(row.account_id, row.contact_id)
  if (!conv) return { state: 'skipped', error: 'no conversation for contact' }
  const idempotency = { scope: 'ttc_event' as const, scopeId: row.id, step: row.event_type, strictContent: false }
  const base = { idempotency, accountId: row.account_id, userId: conv.ownerUserId, conversationId: conv.conversationId, contactId: row.contact_id }
  try {
    if (cfg.template_name) {
      const vars = eventVars(row)
      await deps.sendTemplate({ ...base, templateName: cfg.template_name, language: cfg.language, params: (cfg.param_keys ?? []).slice(0, 10).map((k) => vars[k] ?? '') })
    } else if (cfg.body_text) {
      await deps.sendText({ ...base, text: renderBody(cfg.body_text, eventVars(row)) })
    } else return { state: 'skipped', error: 'no template or body configured' }
    return { state: 'sent' }
  } catch (e) {
    // Policy blocks (STOP, closed 24h window, unapproved template) are final, not retryable.
    if (e instanceof SendBlockedError) return { state: 'skipped', error: e.message }
    // Unknown outcome must never be auto-resent; needs a human.
    if (e instanceof SendUncertainError) return { state: 'failed', error: e.message }
    return { state: 'retry', error: (e as Error).message.slice(0, 300) }
  }
}

