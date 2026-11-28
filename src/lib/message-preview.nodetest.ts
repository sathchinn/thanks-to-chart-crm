import test from 'node:test'
import assert from 'node:assert/strict'
import { extractVars, renderPreview } from './message-preview.ts'
test('renders known vars, keeps unknown ones visible', () => {
  assert.equal(renderPreview('Hi {{name}}, {{ Product }} / {{x}}'), 'Hi Asha, TTC Crude Oil / {{x}}')
  assert.deepEqual(extractVars('{{name}} {{NAME}} {{date}}'), ['name', 'date'])
})
