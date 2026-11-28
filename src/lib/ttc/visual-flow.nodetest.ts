import test from 'node:test'
import assert from 'node:assert/strict'
import { emptyFlow, fromServer, toPayload, validate } from './visual-flow.ts'

test('figma flow: trigger -> condition -> yes:delay / no:whatsapp template', () => {
  const f = { ...emptyFlow(), name: 'W', trigger: 'keyword_match' as const, keywords: 'price, trial', cond: { subject: 'message_content' as const, operand: '', value: 'crude' },
    yes: { type: 'wait' as const, amount: 2, unit: 'hours' as const }, no: { type: 'send_template' as const, template_name: 'welcome', language: 'en_US' } }
  assert.deepEqual(validate(f), [])
  const p = toPayload(f, false)
  assert.equal(p.is_active, false); assert.deepEqual(p.trigger_config, { keywords: ['price', 'trial'] })
  assert.equal(p.steps[0]!.step_type, 'condition'); assert.equal(p.steps[0]!.branches!.yes[0]!.step_type, 'wait'); assert.equal(p.steps[0]!.branches!.no[0]!.step_type, 'send_template')
  const back = fromServer({ name: 'W', trigger_type: p.trigger_type, trigger_config: p.trigger_config as { keywords: string[] } }, p.steps as never)
  assert.deepEqual(back, f)
})
test('validation blocks incomplete flows; unsupported shapes are not silently converted', () => {
  assert.ok(validate(emptyFlow()).length > 0)
  assert.ok(validate({ ...emptyFlow(), trigger: 'keyword_match', yes: { type: 'send_message', text: 'x' } }).some((m) => m.includes('keyword')))
  assert.equal(fromServer({ name: 'x', trigger_type: 'tag_added', trigger_config: null }, []), null)
  assert.equal(fromServer({ name: 'x', trigger_type: 'new_message_received', trigger_config: null }, [{ step_type: 'add_tag', step_config: {} }, { step_type: 'wait', step_config: {} }] as never), null)
})
