import { test } from 'node:test'
import assert from 'node:assert/strict'
import { constants, createCipheriv, createDecipheriv, generateKeyPairSync, publicEncrypt, randomBytes } from 'node:crypto'
import { decryptFlowRequest, encryptFlowResponse, FlowCryptoError } from './flow-crypto.ts'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
function clientEnvelope(obj: unknown) {
  const aes = randomBytes(16), iv = randomBytes(12)
  const c = createCipheriv('aes-128-gcm', aes, iv)
  const enc = Buffer.concat([c.update(JSON.stringify(obj)), c.final(), c.getAuthTag()])
  return { aes, iv, env: { encrypted_flow_data: enc.toString('base64'), initial_vector: iv.toString('base64'),
    encrypted_aes_key: publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, aes).toString('base64') } }
}
test('decrypt request and encrypt response round-trip (flipped IV)', () => {
  const { aes, iv, env } = clientEnvelope({ action: 'INIT', flow_token: 't' })
  const d = decryptFlowRequest(env, pem)
  assert.deepEqual(d.payload, { action: 'INIT', flow_token: 't' })
  const out = Buffer.from(encryptFlowResponse({ screen: 'FORMAT', data: {} }, d.aesKey, d.iv), 'base64')
  const dec = createDecipheriv('aes-128-gcm', aes, Buffer.from(iv.map((x) => ~x & 0xff))); dec.setAuthTag(out.subarray(out.length - 16))
  assert.equal(Buffer.concat([dec.update(out.subarray(0, out.length - 16)), dec.final()]).toString(), '{"screen":"FORMAT","data":{}}')
})
test('tampered ciphertext -> 421; malformed -> 400; missing key -> 503', () => {
  const { env } = clientEnvelope({ a: 1 })
  const bad = { ...env, encrypted_flow_data: Buffer.from('x'.repeat(40)).toString('base64') }
  assert.throws(() => decryptFlowRequest(bad, pem), (e: unknown) => e instanceof FlowCryptoError && e.httpStatus === 421)
  assert.throws(() => decryptFlowRequest({}, pem), (e: unknown) => e instanceof FlowCryptoError && e.httpStatus === 400)
  assert.throws(() => decryptFlowRequest(env, undefined), (e: unknown) => e instanceof FlowCryptoError && e.httpStatus === 503)
})
