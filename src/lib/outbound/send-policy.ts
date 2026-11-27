// ONE place that decides whether a WhatsApp message may be sent.
// Pure. Rules (WhatsApp Business policy + TTC opt-out):
//  - opted-out recipients get nothing except an explicit, essential
//    opt-out confirmation;
//  - free-form (session) messages only inside the 24h customer-service
//    window; outside it an approved template is required.

export type SendKind = 'session' | 'template'

export interface SendPolicyInput {
  kind: SendKind
  lastInboundAt: string | Date | null | undefined
  optedOut: boolean
  /** Only the STOP confirmation itself may set this. */
  isOptOutConfirmation?: boolean
  templateApproved?: boolean
  now?: number
}

export type SendDecision =
  | { allowed: true }
  | { allowed: false; reason: 'opted_out' | 'outside_24h_window' | 'template_not_approved' }

export const SERVICE_WINDOW_MS = 24 * 3600 * 1000

export function isServiceWindowOpen(
  lastInboundAt: string | Date | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!lastInboundAt) return false
  const t = new Date(lastInboundAt).getTime()
  return Number.isFinite(t) && now - t < SERVICE_WINDOW_MS
}

export function evaluateSendPolicy(i: SendPolicyInput): SendDecision {
  if (i.optedOut && !i.isOptOutConfirmation) return { allowed: false, reason: 'opted_out' }
  if (i.kind === 'template') {
    if (i.templateApproved === false) return { allowed: false, reason: 'template_not_approved' }
    return { allowed: true }
  }
  if (!isServiceWindowOpen(i.lastInboundAt, i.now)) {
    return { allowed: false, reason: 'outside_24h_window' }
  }
  return { allowed: true }
}
