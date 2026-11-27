import type { IntentRow, IntentState, LedgerStore, NewIntent } from './ledger'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

const COLS = 'id, idempotency_key, state, attempts, provider_message_id, last_error, payload'

export function supabaseLedgerStore(db: Db): LedgerStore {
  return {
    async begin(intent: NewIntent) {
      const ins = await db
        .from('wa_outbound_intents')
        .upsert(intent, { onConflict: 'idempotency_key', ignoreDuplicates: true })
        .select(COLS)
      if (ins.error) throw new Error(`ledger begin failed: ${ins.error.message}`)
      if (ins.data && ins.data.length === 1) return { created: true, row: ins.data[0] as IntentRow }
      const sel = await db
        .from('wa_outbound_intents')
        .select(COLS)
        .eq('idempotency_key', intent.idempotency_key)
        .eq('account_id', intent.account_id)
        .single()
      if (sel.error) throw new Error(`ledger read failed: ${sel.error.message}`)
      return { created: false, row: sel.data as IntentRow }
    },
    async markSending(id: string, from: IntentState[]) {
      const { data, error } = await db
        .from('wa_outbound_intents')
        .update({ state: 'sending', sending_at: new Date().toISOString() })
        .eq('id', id)
        .in('state', from)
        .select('id')
      if (error) throw new Error(`ledger markSending failed: ${error.message}`)
      // attempts incremented by trigger on entering 'sending' (see migration)
      return (data?.length ?? 0) === 1
    },
    async markSent(id, providerMessageId) {
      const { error } = await db
        .from('wa_outbound_intents')
        .update({ state: 'sent', provider_message_id: providerMessageId, completed_at: new Date().toISOString(), last_error: null })
        .eq('id', id)
      if (error) throw new Error(`ledger markSent failed: ${error.message}`)
    },
    async markRejected(id, e) {
      const { error } = await db.from('wa_outbound_intents').update({ state: 'rejected', last_error: e }).eq('id', id)
      if (error) throw new Error(`ledger markRejected failed: ${error.message}`)
    },
    async markUncertain(id, e) {
      const { error } = await db.from('wa_outbound_intents').update({ state: 'uncertain', last_error: e }).eq('id', id)
      if (error) throw new Error(`ledger markUncertain failed: ${error.message}`)
    },
  }
}
