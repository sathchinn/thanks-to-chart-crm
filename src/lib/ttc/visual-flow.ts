// Visual Builder model (Figma 7:614) <-> existing automations engine payload. Pure; unit-tested.
export type Trigger = 'new_message_received' | 'first_inbound_message' | 'keyword_match' | 'new_contact_created'
export type Cond = { subject: 'message_content' | 'contact_field' | 'tag_presence'; operand: string; value: string }
export type Action =
  | { type: 'wait'; amount: number; unit: 'minutes' | 'hours' | 'days' }
  | { type: 'send_template'; template_name: string; language: string }
  | { type: 'send_message'; text: string }
export type VisualFlow = { name: string; trigger: Trigger; keywords: string; cond: Cond | null; yes: Action | null; no: Action | null }

export type ApiStep = { step_type: string; step_config: Record<string, unknown>; branches?: { yes: ApiStep[]; no: ApiStep[] } }
export const emptyFlow = (): VisualFlow => ({ name: '', trigger: 'new_message_received', keywords: '', cond: null, yes: null, no: null })

const step = (a: Action): ApiStep => a.type === 'wait' ? { step_type: 'wait', step_config: { amount: a.amount, unit: a.unit } }
  : a.type === 'send_template' ? { step_type: 'send_template', step_config: { template_name: a.template_name, language: a.language } }
  : { step_type: 'send_message', step_config: { text: a.text } }

export function toPayload(f: VisualFlow, isActive: boolean) {
  const kw = f.keywords.split(',').map((k) => k.trim()).filter(Boolean)
  const steps: ApiStep[] = f.cond
    ? [{ step_type: 'condition', step_config: { ...f.cond }, branches: { yes: f.yes ? [step(f.yes)] : [], no: f.no ? [step(f.no)] : [] } }]
    : f.yes ? [step(f.yes)] : []
  return { name: f.name.trim() || 'Untitled workflow', description: null, trigger_type: f.trigger, trigger_config: f.trigger === 'keyword_match' ? { keywords: kw } : {}, is_active: isActive, steps }
}

/** Human-readable problems that block testing/activation (mirrors what the engine would reject). */
export function validate(f: VisualFlow): string[] {
  const out: string[] = []
  if (f.trigger === 'keyword_match' && !f.keywords.split(',').some((k) => k.trim())) out.push('Add at least one keyword for the trigger.')
  if (f.cond && !f.cond.value.trim() && f.cond.subject !== 'tag_presence') out.push('Condition needs a value.')
  if (f.cond && f.cond.subject !== 'message_content' && !f.cond.operand.trim()) out.push('Condition needs a field / tag.')
  const chk = (a: Action | null, lane: string) => {
    if (!a) return
    if (a.type === 'send_template' && !a.template_name) out.push(`${lane}: select an approved template.`)
    if (a.type === 'send_message' && !a.text.trim()) out.push(`${lane}: enter the message text.`)
    if (a.type === 'wait' && !(a.amount >= 1)) out.push(`${lane}: delay must be at least 1.`)
  }
  chk(f.yes, f.cond ? 'Yes branch' : 'Action'); chk(f.no, 'No branch')
  if (!f.yes && !f.no) out.push('Add at least one action (Delay or WhatsApp action).')
  return out
}

const fromStep = (s?: ApiStep): Action | null => !s ? null : s.step_type === 'wait' ? { type: 'wait', amount: Number(s.step_config.amount ?? 1), unit: (s.step_config.unit as 'minutes') ?? 'hours' }
  : s.step_type === 'send_template' ? { type: 'send_template', template_name: String(s.step_config.template_name ?? ''), language: String(s.step_config.language ?? 'en_US') }
  : s.step_type === 'send_message' ? { type: 'send_message', text: String(s.step_config.text ?? '') } : null
/** null when the automation uses step types the visual builder cannot represent (edit it in the Automation Builder). */
export function fromServer(a: { name: string; trigger_type: string; trigger_config: { keywords?: string[] } | null }, steps: ApiStep[]): VisualFlow | null {
  const f = emptyFlow(); f.name = a.name
  if (!['new_message_received', 'first_inbound_message', 'keyword_match', 'new_contact_created'].includes(a.trigger_type)) return null
  f.trigger = a.trigger_type as Trigger; f.keywords = (a.trigger_config?.keywords ?? []).join(', ')
  if (steps.length === 1 && steps[0]!.step_type === 'condition') {
    const c = steps[0]!.step_config as Cond
    if (!['message_content', 'contact_field', 'tag_presence'].includes(c.subject)) return null
    f.cond = { subject: c.subject, operand: c.operand ?? '', value: c.value ?? '' }
    const b = steps[0]!.branches
    if ((b?.yes.length ?? 0) > 1 || (b?.no.length ?? 0) > 1) return null
    f.yes = fromStep(b?.yes[0]); f.no = fromStep(b?.no[0])
    if ((b?.yes[0] && !f.yes) || (b?.no[0] && !f.no)) return null
  } else if (steps.length <= 1) { f.yes = fromStep(steps[0]); if (steps[0] && !f.yes) return null }
  else return null
  return f
}
