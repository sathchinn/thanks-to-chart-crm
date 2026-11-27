// The ONLY path from application code to a WhatsApp send.
// opt-out + 24h/template policy → durable intent → at-most-once dispatch.
// Dependencies are injected so every branch runs under the Node test runner.
import { createHash } from 'node:crypto'
import { evaluateSendPolicy } from './send-policy.ts'
import { intentKey, sendOnce, type FailureShape, type LedgerStore } from './ledger.ts'
import type {
  InteractiveButton,
  InteractiveListSection,
  MediaKind,
  SendTemplateMessageArgs,
} from '@/lib/whatsapp/meta-api'

export type OutboundMessage =
  | { type: 'text'; text: string; contextMessageId?: string }
  | {
      type: 'media'
      kind: MediaKind
      link: string
      caption?: string
      filename?: string
      contextMessageId?: string
    }
  | {
      type: 'buttons'
      bodyText: string
      buttons: InteractiveButton[]
      headerText?: string
      footerText?: string
      contextMessageId?: string
    }
  | {
      type: 'list'
      bodyText: string
      buttonLabel: string
      sections: InteractiveListSection[]
      headerText?: string
      footerText?: string
      contextMessageId?: string
    }
  | {
      type: 'template'
      templateName: string
      language?: string
      /** Local row. Its status is what proves approval: no row = blocked. */
      template?: SendTemplateMessageArgs['template']
      messageParams?: SendTemplateMessageArgs['messageParams']
      params?: string[]
      contextMessageId?: string
    }
  | { type: 'reaction'; targetMessageId: string; emoji: string }

/** Names ONE logical send. Must be identical when that send is retried. */
export interface IdempotencyRef {
  scope: 'flow_run' | 'automation_exec' | 'ai_reply' | 'manual' | 'broadcast_recipient' | 'reaction' | 'ttc_event'
  scopeId: string
  step: string
  /** Reject reuse of this key with different content. */
  strictContent?: boolean
}

export interface OutboundRequest {
  accountId: string
  contactId: string
  /** Required for everything except templates (it carries the 24h window). */
  conversationId: string | null
  idempotency: IdempotencyRef
  /** Address candidates, tried in order only on "recipient not allowed". */
  recipients: string[]
  message: OutboundMessage
}

export interface OutboundResult {
  messageId: string
  /** Address that worked. null when an earlier attempt had already sent it. */
  to: string | null
  duplicate: boolean
}

export interface TransportDeps {
  store: LedgerStore
  isOptedOut(accountId: string, contactId: string): Promise<boolean>
  lastInboundAt(accountId: string, conversationId: string, contactId: string): Promise<string | null>
  deliver(to: string, message: OutboundMessage): Promise<string>
  isRecipientNotAllowed(message: string): boolean
  now?: () => number
}

export class SendBlockedError extends Error {
  readonly reason: string
  constructor(reason: string) {
    super(`send blocked: ${reason}`)
    this.name = 'SendBlockedError'
    this.reason = reason
  }
}
export class SendUncertainError extends Error {
  constructor(detail: string) {
    super(`send outcome uncertain (needs reconciliation): ${detail}`)
    this.name = 'SendUncertainError'
  }
}
/** Someone else holds this send, or a crash left it mid-send. Never resend. */
export class SendInFlightError extends SendUncertainError {
  constructor() {
    super('this message is already being sent, or a previous attempt stopped mid-send')
    this.name = 'SendInFlightError'
  }
}
export class SendRejectedError extends Error {
  constructor(detail: string) {
    super(detail)
    this.name = 'SendRejectedError'
  }
}

/** Duck-typed so MetaApiError, fetch errors and timeouts all classify. */
export function toFailureShape(err: unknown): FailureShape {
  const e = err as { httpStatus?: number; name?: string; message?: string } | null
  const name = e?.name ?? ''
  return {
    httpStatus: typeof e?.httpStatus === 'number' ? e.httpStatus : null,
    timeout: name === 'TimeoutError' || name === 'AbortError',
    network: err instanceof TypeError,
    message: e?.message,
  }
}

function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

/** Hash only: the ledger never stores message text or phone numbers. */
export function contentFingerprint(message: OutboundMessage): string {
  const content = message.type === 'template' ? { ...message, template: undefined } : message
  return createHash('sha256').update(stableJson(content)).digest('hex')
}

export async function dispatchOutbound(
  deps: TransportDeps,
  req: OutboundRequest,
): Promise<OutboundResult> {
  const { accountId, contactId, conversationId, message, idempotency } = req
  if (!contactId) throw new SendBlockedError('missing_contact')
  if (!idempotency.scopeId || !idempotency.step) throw new Error('idempotency reference is incomplete')
  if (req.recipients.length === 0) throw new Error('no recipient address')

  const kind = message.type === 'template' ? 'template' : 'session'
  const fingerprint = contentFingerprint(message)
  let workingTo: string | null = null

  // Runs only when we are about to hit Meta, so replaying an already-sent
  // intent returns its result even if the window has since closed.
  const authorize = async () => {
    const optedOut = await deps.isOptedOut(accountId, contactId)
    const lastInboundAt =
      kind === 'session' && conversationId
        ? await deps.lastInboundAt(accountId, conversationId, contactId)
        : null
    const decision = evaluateSendPolicy({
      kind,
      lastInboundAt,
      optedOut,
      templateApproved:
        message.type === 'template'
          ? String(message.template?.status ?? '').toUpperCase() === 'APPROVED'
          : undefined,
      now: deps.now?.(),
    })
    if (!decision.allowed) throw new SendBlockedError(decision.reason)
  }

  const result = await sendOnce(
    deps.store,
    {
      idempotency_key: intentKey({
        accountId,
        scope: idempotency.scope,
        scopeId: idempotency.scopeId,
        step: idempotency.step,
      }),
      account_id: accountId,
      conversation_id: conversationId,
      contact_id: contactId,
      kind,
      payload: { type: message.type, fingerprint },
    },
    async () => {
      let lastError: unknown = null
      for (const to of req.recipients) {
        try {
          const providerMessageId = await deps.deliver(to, message)
          workingTo = to
          return { providerMessageId }
        } catch (err) {
          const text = err instanceof Error ? err.message : String(err)
          if (!deps.isRecipientNotAllowed(text)) throw err
          lastError = err
        }
      }
      throw lastError
    },
    toFailureShape,
    { authorize, expectedFingerprint: idempotency.strictContent ? fingerprint : undefined },
  )

  switch (result.status) {
    case 'sent':
      return { messageId: result.providerMessageId, to: workingTo, duplicate: result.duplicate }
    case 'rejected':
      throw new SendRejectedError(result.error)
    case 'uncertain':
      throw new SendUncertainError(result.error)
    case 'in_flight':
      throw new SendInFlightError()
    case 'conflict':
      throw new SendBlockedError('idempotency_key_reused')
  }
}
