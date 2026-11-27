// Server-side identity of a broadcast recipient. Both broadcast paths use
// this so opt-out and idempotency come from the DB, never from the client.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

export async function loadBroadcastRecipient(
  db: Db,
  accountId: string,
  recipientRowId: string,
): Promise<{ contactId: string; phone: string | null; templateName: string }> {
  const { data, error } = await db
    .from('broadcast_recipients')
    .select('contact_id, contact:contacts(phone, account_id), broadcast:broadcasts!inner(account_id, template_name)')
    .eq('id', recipientRowId)
    .eq('broadcast.account_id', accountId)
    .maybeSingle()
  if (error) throw new Error(`recipient lookup failed: ${error.message}`)
  const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] : v) ?? null
  const broadcast = one<{ account_id: string; template_name: string }>(data?.broadcast)
  const contact = one<{ phone: string | null; account_id: string }>(data?.contact)
  if (!data?.contact_id || broadcast?.account_id !== accountId || contact?.account_id !== accountId) {
    throw new Error('Broadcast recipient not found in this account')
  }
  return { contactId: data.contact_id, phone: contact.phone, templateName: broadcast.template_name }
}
