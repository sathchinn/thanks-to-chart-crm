// Production wiring for the transport boundary. This is the only module
// allowed to import the Meta send functions (enforced by boundary.nodetest.ts).
import {
  sendInteractiveButtons,
  sendInteractiveList,
  sendMediaMessage,
  sendReactionMessage,
  sendTemplateMessage,
  sendTextMessage,
} from '@/lib/whatsapp/meta-api'
import { isRecipientNotAllowedError, phoneVariants } from '@/lib/whatsapp/phone-utils'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { isOptedOut } from '@/lib/ttc/optout'
import { supabaseLedgerStore } from './supabase-store'
import {
  dispatchOutbound,
  type OutboundMessage,
  type OutboundRequest,
  type OutboundResult,
} from './transport-core'

export * from './transport-core'

export interface MetaCredentials {
  phoneNumberId: string
  accessToken: string
}

async function deliverViaMeta(
  creds: MetaCredentials,
  to: string,
  message: OutboundMessage,
): Promise<string> {
  const base = { ...creds, to }
  switch (message.type) {
    case 'text': {
      const { type: _type, ...m } = message
      return (await sendTextMessage({ ...base, ...m })).messageId
    }
    case 'media': {
      const { type: _type, ...m } = message
      return (await sendMediaMessage({ ...base, ...m })).messageId
    }
    case 'buttons': {
      const { type: _type, ...m } = message
      return (await sendInteractiveButtons({ ...base, ...m })).messageId
    }
    case 'list': {
      const { type: _type, ...m } = message
      return (await sendInteractiveList({ ...base, ...m })).messageId
    }
    case 'template': {
      const { type: _type, ...m } = message
      return (await sendTemplateMessage({ ...base, ...m })).messageId
    }
    case 'reaction': {
      const { type: _type, ...m } = message
      return (await sendReactionMessage({ ...base, ...m })).messageId
    }
  }
}

export type SendWhatsAppArgs = Omit<OutboundRequest, 'recipients'> & {
  credentials: MetaCredentials
  target: { target: string; isPhone: boolean }
}

export async function sendWhatsApp(args: SendWhatsAppArgs): Promise<OutboundResult> {
  const { credentials, target, ...request } = args
  // Ledger and opt-out tables are service-role only; every query below is
  // filtered by account_id.
  const db = supabaseAdmin()
  return dispatchOutbound(
    {
      store: supabaseLedgerStore(db),
      isOptedOut: (accountId, contactId) => isOptedOut(db, accountId, contactId),
      async lastInboundAt(accountId, conversationId, contactId) {
        const { data, error } = await db
          .from('conversations')
          .select('last_inbound_at')
          .eq('id', conversationId)
          .eq('account_id', accountId)
          .eq('contact_id', contactId)
          .maybeSingle()
        if (error) throw new Error(`policy lookup failed: ${error.message}`)
        return data?.last_inbound_at ?? null
      },
      deliver: (to, message) => deliverViaMeta(credentials, to, message),
      isRecipientNotAllowed: isRecipientNotAllowedError,
    },
    // A business-scoped user ID has one form; only phones get variants.
    { ...request, recipients: target.isPhone ? phoneVariants(target.target) : [target.target] },
  )
}

/**
 * For a replayed send: did the earlier attempt also save the inbox row?
 * Returns its id, or null when the caller still needs to insert it.
 */
export async function findPersistedMessage(
  conversationId: string,
  whatsappMessageId: string,
): Promise<string | null> {
  const { data, error } = await supabaseAdmin()
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .eq('message_id', whatsappMessageId)
    .limit(1)
  if (error) throw new Error(`message lookup failed: ${error.message}`)
  return data?.[0]?.id ?? null
}
