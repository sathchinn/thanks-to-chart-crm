// DB layer for the universal filter: resolves person-level rules and applies the tree to a query.
import type { SupabaseClient } from '@supabase/supabase-js'
import { ValidationError } from './validate.ts'
import { buildExpr, parseFilter, ruleExpr, type FieldMap, type Resolver } from './filters.ts'

const PERSON_LIMIT = 5000

export function personResolver(db: SupabaseClient, accountId: string): Resolver {
  return async (spec, rule) => {
    let pq = db.from('ttc_person').select('id').eq('account_id', accountId).eq('status', 'active').limit(PERSON_LIMIT)
    if (spec.col === 'tags') {
      const vals = (rule.op === 'in' ? rule.value : [rule.value]) as string[]
      pq = rule.op === 'in' ? pq.overlaps('tags', vals) : pq.contains('tags', vals)
    } else pq = pq.or(ruleExpr(spec, spec.col, rule))
    const { data, error } = await pq
    if (error) throw new Error('database_error')
    return (data ?? []).map((r) => r.id as string)
  }
}

/** Compile the request's `filter` param to a PostgREST expression (null = no filter). Apply with `q.or(expr)`.
 *  Returns a string, never the query builder: builders are thenable and would be executed by `await`. */
export async function filterExpr(sp: URLSearchParams, fields: FieldMap, db: SupabaseClient, accountId: string, personCol = 'person_id'): Promise<string | null> {
  const parts: string[] = []
  const seg = sp.get('segment') // saved filter / segment id, combined with any ad-hoc filter by AND
  if (seg) {
    if (!/^[0-9a-f-]{36}$/i.test(seg)) throw new ValidationError('segment must be a UUID')
    const { data, error } = await db.from('ttc_saved_filter').select('definition').eq('id', seg).eq('account_id', accountId).maybeSingle()
    if (error) throw new Error('database_error')
    if (!data) throw new ValidationError('segment not found')
    const e = await exprFromRaw(JSON.stringify(data.definition), fields, db, accountId, personCol); if (e) parts.push(e)
  }
  const adhoc = await exprFromRaw(sp.get('filter'), fields, db, accountId, personCol); if (adhoc) parts.push(adhoc)
  return parts.length ? (parts.length === 1 ? parts[0]! : `and(${parts.join(',')})`) : null
}
/** Same, from a raw JSON string (saved filters / segments). `personCol='contact_id'` maps people → linked contacts. */
export async function exprFromRaw(raw: string | null, fields: FieldMap, db: SupabaseClient, accountId: string, personCol = 'person_id'): Promise<string | null> {
  const g = parseFilter(raw, fields)
  if (!g) return null
  let resolver = personResolver(db, accountId)
  if (personCol === 'contact_id') {
    const byPerson = resolver
    resolver = async (spec, rule) => {
      const ids = await byPerson(spec, rule)
      if (!ids.length) return []
      const { data, error } = await db.from('ttc_contact_person').select('contact_id').eq('account_id', accountId).in('person_id', ids).limit(PERSON_LIMIT)
      if (error) throw new Error('database_error')
      return (data ?? []).map((r) => r.contact_id as string)
    }
  }
  return buildExpr(g, fields, resolver, personCol)
}

/** Contact ids of a saved person-level segment (people → linked contacts), paged. RLS-scoped client OK. */
export async function segmentContactIds(db: SupabaseClient, segmentId: string): Promise<Set<string>> {
  const { data: seg, error } = await db.from('ttc_saved_filter').select('account_id, definition').eq('id', segmentId).maybeSingle()
  if (error) throw new Error(`Failed to load segment: ${error.message}`)
  if (!seg) throw new Error('Segment not found')
  const accountId = seg.account_id as string
  const expr = await exprFromRaw(JSON.stringify(seg.definition), {}, db, accountId, 'person_id')
  const out = new Set<string>()
  for (let from = 0; ; from += 1000) {
    let q = db.from('ttc_contact_person').select('contact_id').eq('account_id', accountId).order('contact_id').range(from, from + 999)
    if (expr) q = q.or(expr)
    const { data, error: e } = await q
    if (e) throw new Error(`Failed to resolve segment: ${e.message}`)
    for (const r of data ?? []) out.add(r.contact_id as string)
    if ((data?.length ?? 0) < 1000) break
  }
  return out
}
