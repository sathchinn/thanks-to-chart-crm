// Fails the build if any code can reach a WhatsApp send around the transport.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../../', import.meta.url))
const DEFINES = 'lib/whatsapp/meta-api.ts'
const TRANSPORT = 'lib/outbound/transport.ts'
const SENDERS = /\bsend(Text|Media|Template|Reaction)Message\b|\bsendInteractive(Buttons|List)\b/

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.tsx?$/.test(name) && !/\.(test|nodetest|test-helper)\.tsx?$/.test(name) ? [path] : []
  })
}
const files = sources(SRC)
  .map((p) => ({ name: relative(SRC, p).replaceAll('\\', '/'), text: readFileSync(p, 'utf8') }))
  .filter((f) => f.name !== DEFINES && f.name !== TRANSPORT)
const withoutComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')

test('only the transport references Meta send functions', () => {
  assert.ok(files.length > 100, 'source scan found too few files')
  const offenders = files.filter((f) => SENDERS.test(withoutComments(f.text))).map((f) => f.name)
  assert.deepEqual(offenders, [])
})

test('no namespace, dynamic or re-export access to meta-api', () => {
  const sneaky = /(import\s*\*\s*as\s+\w+\s+from|export\s*\*\s*from|import\(|require\()\s*\(?['"][^'"]*meta-api['"]/
  assert.deepEqual(files.filter((f) => sneaky.test(f.text)).map((f) => f.name), [])
})

test('nothing else posts to the Graph /messages endpoint', () => {
  const offenders = files
    .filter((f) => /graph\.facebook\.com|META_API_BASE/.test(f.text) && /\}\/messages\b/.test(f.text))
    .map((f) => f.name)
  assert.deepEqual(offenders, [])
})

test('every send path goes through the transport', () => {
  for (const name of [
    'lib/flows/meta-send.ts',
    'lib/automations/meta-send.ts',
    'lib/whatsapp/send-message.ts',
    'lib/whatsapp/broadcast-core.ts',
    'app/api/whatsapp/broadcast/route.ts',
    'app/api/whatsapp/react/route.ts',
  ]) {
    const file = files.find((f) => f.name === name)
    assert.ok(file && /\bsendWhatsApp\(/.test(file.text), name)
  }
})
