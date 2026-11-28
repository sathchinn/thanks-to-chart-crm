import test from 'node:test'
import assert from 'node:assert/strict'
import { ttcHref } from './ttc-href.ts'

test('stays inside TTC for shared modules', () => {
  assert.equal(ttcHref('/broadcasts/new', true), '/ttc/broadcasts/new')
  assert.equal(ttcHref('/broadcasts', true), '/ttc/broadcasts')
  assert.equal(ttcHref('/flows', true), '/ttc/flow-builder')
  assert.equal(ttcHref('/flows/abc/runs', true), '/ttc/flows/abc/runs')
  assert.equal(ttcHref('/automations', true), '/ttc/automation-builder')
  assert.equal(ttcHref('/automations/new?template=x', true), '/ttc/automations/new?template=x')
  assert.equal(ttcHref('/inbox?c=1', true), '/ttc/inbox?c=1')
})
test('pass-through outside TTC and for unrelated paths', () => {
  assert.equal(ttcHref('/broadcasts/new', false), '/broadcasts/new')
  assert.equal(ttcHref('/settings?tab=x', true), '/settings?tab=x')
  assert.equal(ttcHref('/ttc/people', true), '/ttc/people')
  assert.equal(ttcHref('https://x.test/flows', true), 'https://x.test/flows')
})
