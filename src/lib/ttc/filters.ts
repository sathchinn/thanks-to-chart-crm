// Universal advanced filters: a validated AND/OR tree compiled to a PostgREST
// expression and applied in the DATABASE (so counts and pagination are exact).
// Field access is whitelisted per module (FieldSpec); values are quoted/escaped.
import { ValidationError } from './validate.ts'

export type Op = 'eq' | 'neq' | 'in' | 'nin' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'between' | 'is_null' | 'not_null' | 'within_days'
export type Rule = { field: string; op: Op; value?: unknown }
export type Group = { op: 'and' | 'or'; rules: (Rule | Group)[] }
export type FieldType = 'text' | 'enum' | 'date' | 'number' | 'uuid'
/** col = SQL column (or PostgREST json path). person = resolved via ttc_person to person_id IN (...). */
export type FieldSpec = { type: FieldType; col: string; values?: readonly string[]; person?: boolean }
export type FieldMap = Record<string, FieldSpec>

const MAX_DEPTH = 4, MAX_RULES = 30, MAX_STR = 200, MAX_IN = 50
const OPS: Record<FieldType, readonly Op[]> = {
  text: ['eq', 'neq', 'in', 'nin', 'contains', 'is_null', 'not_null'],
  enum: ['eq', 'neq', 'in', 'nin'],
  uuid: ['eq', 'neq', 'in', 'nin', 'is_null', 'not_null'],
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'in', 'is_null', 'not_null'],
  date: ['eq', 'gt', 'gte', 'lt', 'lte', 'between', 'is_null', 'not_null', 'within_days'],
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const q = (s: string) => `"${s.replace(/[\\"]/g, '\\$&')}"`

function scalar(spec: FieldSpec, v: unknown, name: string): string {
  if (spec.type === 'number') {
    const n = typeof v === 'number' ? v : Number(v)
    if (!Number.isFinite(n)) throw new ValidationError(`${name}: number expected`)
    return String(n)
  }
  if (typeof v !== 'string' || !v.length || v.length > MAX_STR) throw new ValidationError(`${name}: invalid value`)
  if (spec.type === 'date' && Number.isNaN(Date.parse(v))) throw new ValidationError(`${name}: date expected`)
  if (spec.type === 'uuid' && !UUID.test(v)) throw new ValidationError(`${name}: UUID expected`)
  if (spec.type === 'enum' && !spec.values?.includes(v)) throw new ValidationError(`${name}: must be one of ${spec.values?.join(', ')}`)
  return spec.type === 'date' ? new Date(v).toISOString() : v
}
const list = (spec: FieldSpec, v: unknown, name: string) => {
  if (!Array.isArray(v) || !v.length || v.length > MAX_IN) throw new ValidationError(`${name}: 1-${MAX_IN} values expected`)
  return v.map((x) => scalar(spec, x, name))
}

/** Compile one rule on a concrete column. `now` is injectable for tests. */
export function ruleExpr(spec: FieldSpec, col: string, r: Rule, now = new Date()): string {
  if (!OPS[spec.type].includes(r.op)) throw new ValidationError(`${r.field}: operator ${r.op} not allowed`)
  const val = (s: string) => (spec.type === 'number' ? s : q(s))
  switch (r.op) {
    case 'is_null': return `${col}.is.null`
    case 'not_null': return `${col}.not.is.null`
    case 'in': return `${col}.in.(${list(spec, r.value, r.field).map(val).join(',')})`
    case 'nin': return `${col}.not.in.(${list(spec, r.value, r.field).map(val).join(',')})`
    case 'contains': return `${col}.ilike.${q(`%${scalar(spec, r.value, r.field).replace(/[%_\\]/g, '\\$&')}%`)}`
    case 'between': {
      const [a, b] = Array.isArray(r.value) ? r.value : []
      return `and(${col}.gte.${val(scalar(spec, a, r.field))},${col}.lte.${val(scalar(spec, b, r.field))})`
    }
    case 'within_days': {
      const n = Number(r.value)
      if (!Number.isInteger(n) || n < 0 || n > 3650) throw new ValidationError(`${r.field}: days must be 0-3650`)
      return `and(${col}.gte.${q(now.toISOString())},${col}.lte.${q(new Date(now.getTime() + n * 864e5).toISOString())})`
    }
    default: return `${col}.${r.op}.${val(scalar(spec, r.value, r.field))}`
  }
}

/** Parse + validate untrusted JSON (query string) into a Group. null when absent/empty. */
export function parseFilter(raw: string | null, fields: FieldMap): Group | null {
  if (!raw) return null
  if (raw.length > 8000) throw new ValidationError('filter too large')
  let j: unknown
  try { j = JSON.parse(raw) } catch { throw new ValidationError('filter must be valid JSON') }
  let n = 0
  const walk = (x: unknown, depth: number): Rule | Group => {
    if (depth > MAX_DEPTH || typeof x !== 'object' || x === null) throw new ValidationError('invalid filter')
    const o = x as Record<string, unknown>
    if (o.op === 'and' || o.op === 'or') {
      if (!Array.isArray(o.rules) || o.rules.length > MAX_RULES) throw new ValidationError('invalid filter group')
      return { op: o.op, rules: o.rules.map((r) => walk(r, depth + 1)) }
    }
    if (++n > MAX_RULES) throw new ValidationError('too many filter rules')
    if (typeof o.field !== 'string' || !(o.field in fields) && !o.field.startsWith('person.custom.')) throw new ValidationError(`unknown filter field`)
    return { field: o.field, op: o.op as Op, value: o.value }
  }
  const g = walk(j, 0)
  const root: Group = 'rules' in g ? g : { op: 'and', rules: [g] }
  return root.rules.length ? root : null
}

/** Person-level fields shared by every module: tag, name, custom field. */
export const PERSON_FIELDS: FieldMap = {
  'person.name': { type: 'text', col: 'display_name', person: true },
  'person.tag': { type: 'text', col: 'tags', person: true },
  'person.created_at': { type: 'date', col: 'created_at', person: true },
}
const CUSTOM_KEY = /^[A-Za-z0-9_]{1,40}$/
export function resolveSpec(field: string, fields: FieldMap): FieldSpec {
  if (field.startsWith('person.custom.')) {
    const key = field.slice('person.custom.'.length)
    if (!CUSTOM_KEY.test(key)) throw new ValidationError('invalid custom field key')
    return { type: 'text', col: `custom_fields->>${key}`, person: true }
  }
  return fields[field] ?? PERSON_FIELDS[field] as FieldSpec
}

/** Resolves a person-level rule to matching ttc_person ids (DB layer). */
export type Resolver = (spec: FieldSpec, rule: Rule) => Promise<string[]>
const NIL = '00000000-0000-0000-0000-000000000000'
/** Compile the tree. Person-level rules become `person_id.in.(…)` so any AND/OR nesting stays exact. */
export async function buildExpr(g: Group, fields: FieldMap, people: Resolver, personCol = 'person_id'): Promise<string> {
  const parts = await Promise.all(g.rules.map(async (r): Promise<string | null> => {
    if ('rules' in r) return r.rules.length ? buildExpr(r, fields, people, personCol) : null
    const spec = resolveSpec(r.field, fields)
    if (!spec) throw new ValidationError('unknown filter field')
    if (!spec.person) return ruleExpr(spec, spec.col, r)
    const ids = await people(spec, r)
    return `${personCol}.in.(${(ids.length ? ids : [NIL]).join(',')})`
  }))
  return `${g.op}(${parts.filter(Boolean).join(',')})`
}
