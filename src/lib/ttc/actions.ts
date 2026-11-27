// TTC adapter boundary. Flow nodes call executeTtcAction(); they never
// write TTC tables directly. Every action: runtime-validated config,
// account-scoped, idempotent (key derived from run+node), returns vars.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

export const TTC_ACTIONS = ['request_trial', 'lookup_person'] as const
export type TtcActionName = (typeof TTC_ACTIONS)[number]

export interface TtcActionConfig {
  action: TtcActionName
  /** Flow variable holding the raw username text (request_trial). */
  username_var?: string
  /** Variable that receives the result code (default `ttc_result`). */
  result_var?: string
  next_node_key: string
}

export interface TtcActionContext {
  accountId: string
  contactId: string
  runId: string
  nodeKey: string
  vars: Record<string, unknown>
}

export class TtcActionError extends Error {
  readonly code: 'invalid_config' | 'contact_not_found' | 'db_error'
  constructor(message: string, code: 'invalid_config' | 'contact_not_found' | 'db_error') {
    super(message)
    this.name = 'TtcActionError'
    this.code = code
  }
}

const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,40}$/

export function parseTtcActionConfig(raw: unknown): TtcActionConfig {
  const c = (raw ?? {}) as Record<string, unknown>
  if (!TTC_ACTIONS.includes(c.action as TtcActionName)) {
    throw new TtcActionError(`unknown ttc action: ${String(c.action)}`, 'invalid_config')
  }
  if (typeof c.next_node_key !== 'string' || !c.next_node_key) {
    throw new TtcActionError('next_node_key required', 'invalid_config')
  }
  const resultVar = (c.result_var as string | undefined) ?? 'ttc_result'
  if (!VAR_NAME.test(resultVar)) throw new TtcActionError('invalid result_var', 'invalid_config')
  if (c.action === 'request_trial') {
    if (typeof c.username_var !== 'string' || !VAR_NAME.test(c.username_var)) {
      throw new TtcActionError('username_var required for request_trial', 'invalid_config')
    }
  }
  return {
    action: c.action as TtcActionName,
    username_var: c.username_var as string | undefined,
    result_var: resultVar,
    next_node_key: c.next_node_key,
  }
}

export function ttcIdempotencyKey(ctx: Pick<TtcActionContext, 'accountId' | 'runId' | 'nodeKey'>): string {
  return `flow_run:${ctx.runId}:${ctx.nodeKey}`
}

export async function executeTtcAction(
  db: Db,
  ctx: TtcActionContext,
  rawConfig: unknown,
): Promise<{ vars: Record<string, string> }> {
  const cfg = parseTtcActionConfig(rawConfig)
  const resultVar = cfg.result_var ?? 'ttc_result'

  // Account-scoped contact load: a contact id from another account is "not found".
  const { data: contact, error } = await db
    .from('contacts')
    .select('id, phone')
    .eq('id', ctx.contactId)
    .eq('account_id', ctx.accountId)
    .maybeSingle()
  if (error) throw new TtcActionError(error.message, 'db_error')
  if (!contact) throw new TtcActionError('contact not found in account', 'contact_not_found')

  if (cfg.action === 'request_trial') {
    const { data, error: rpcErr } = await db.rpc('ttc_request_trial', {
      p_account_id: ctx.accountId,
      p_contact_id: ctx.contactId,
      p_whatsapp: contact.phone ?? '',
      p_username: String(ctx.vars[cfg.username_var as string] ?? ''),
      p_idempotency_key: ttcIdempotencyKey(ctx),
    })
    if (rpcErr) throw new TtcActionError(rpcErr.message, 'db_error')
    const r = (data ?? {}) as { result?: string; access_status?: string; end_date?: string | null }
    const out: Record<string, string> = { [resultVar]: r.result ?? 'error' }
    if (r.access_status) out[`${resultVar}_access_status`] = r.access_status
    if (r.end_date) out[`${resultVar}_end_date`] = r.end_date
    return { vars: out }
  }

  // lookup_person: is this contact already linked to a TTC person?
  const { data: link, error: linkErr } = await db
    .from('ttc_contact_person')
    .select('person_id')
    .eq('account_id', ctx.accountId)
    .eq('contact_id', ctx.contactId)
    .maybeSingle()
  if (linkErr) throw new TtcActionError(linkErr.message, 'db_error')
  return { vars: { [resultVar]: link ? 'found' : 'not_found' } }
}
