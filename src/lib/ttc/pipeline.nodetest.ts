import test from 'node:test'
import assert from 'node:assert/strict'
import { distinctMeaningful, evaluateStage, isMeaningful, STAGES, type QualifyingEvent, type Signals } from './pipeline.ts'

const base: Signals = { inboundTexts: [], trial: 'none', booking: false, paymentLink: false, paid: false }
test('exactly the five required stages, in order', () => {
  assert.deepEqual(STAGES.map((s) => s.name), ['New Lead', 'Qualified', 'Proposal Sent', 'Not Qualified', 'Won'])
})
test('emoji-only messages never qualify', () => {
  for (const t of ['👍', '😊', '😂', '😭']) assert.equal(isMeaningful(t), false)
  assert.equal(evaluateStage({ ...base, trial: 'active', inboundTexts: ['👍', '😊'] }), 'new_lead')
})
test('qualified needs a verified event AND a meaningful message', () => {
  assert.equal(evaluateStage({ ...base, inboundTexts: ['I want the trial'] }), 'new_lead')
  assert.equal(evaluateStage({ ...base, trial: 'open', inboundTexts: ['I want the trial'] }), 'qualified')
  assert.equal(evaluateStage({ ...base, booking: true, inboundTexts: ['book me in'] }), 'qualified')
})
test('payment events drive Proposal Sent and Won; paid wins over link', () => {
  assert.equal(evaluateStage({ ...base, paymentLink: true }), 'proposal_sent')
  assert.equal(evaluateStage({ ...base, paymentLink: true, paid: true }), 'won')
})
test('rejected trial with nothing else is Not Qualified', () => {
  assert.equal(evaluateStage({ ...base, trial: 'rejected' }), 'not_qualified')
  assert.equal(evaluateStage({ ...base, trial: 'rejected', booking: true }), 'new_lead')
})
test('repeated or greeting-only inbound messages never qualify', () => {
  assert.equal(distinctMeaningful(['I want the trial', 'I want the trial', 'i want the  trial']), 1)
  for (const t of ['hi', 'Hello!', 'ok', 'thanks', 'yes']) assert.equal(isMeaningful(t), false)
  assert.equal(evaluateStage({ ...base, trial: 'open', inboundTexts: ['hi', 'hi', 'hi', 'ok', '👍'] }), 'new_lead')
})
test('only configured qualifying events move a lead', () => {
  const only = (...e: QualifyingEvent[]) => new Set<QualifyingEvent>(e)
  assert.equal(evaluateStage({ ...base, trial: 'active', inboundTexts: ['I want the trial'] }, only('booking')), 'new_lead')
  assert.equal(evaluateStage({ ...base, paid: true }, only('trial')), 'new_lead')
  assert.equal(evaluateStage({ ...base, paid: true }, only('payment_paid')), 'won')
})
