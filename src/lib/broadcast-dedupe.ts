// Duplicate-send protection for broadcast campaigns (pure part is unit-tested).
import type { SupabaseClient } from '@supabase/supabase-js'

/** Same contact twice in one audience (e.g. tag + segment overlap) must receive one message. */
export function dedupeById<T extends { id: string }>(rows: readonly T[]): { unique: T[]; removed: number } {
  const seen = new Set<string>()
  const unique: T[] = []
  for (const r of rows) if (!seen.has(r.id)) { seen.add(r.id); unique.push(r) }
  return { unique, removed: rows.length - unique.length }
}

/** Contacts that already received (or are queued for) the same template from ANOTHER broadcast in the window. */
export async function recentlyMessagedContactIds(
  db: SupabaseClient, templateName: string, contactIds: readonly string[], currentBroadcastId: string, hours = 24,
): Promise<Set<string>> {
  const since = new Date(Date.now() - hours * 3_600_000).toISOString()
  const out = new Set<string>()
  for (let i = 0; i < contactIds.length; i += 200) {
    const { data, error } = await db.from('broadcast_recipients')
      .select('contact_id, broadcasts!inner(template_name)')
      .in('contact_id', contactIds.slice(i, i + 200)).neq('broadcast_id', currentBroadcastId)
      .in('status', ['pending', 'sent', 'delivered', 'read', 'replied']).eq('broadcasts.template_name', templateName).gte('created_at', since)
    if (error) throw new Error(`Failed duplicate-send check: ${error.message}`)
    for (const r of data ?? []) out.add(r.contact_id as string)
  }
  return out
}
