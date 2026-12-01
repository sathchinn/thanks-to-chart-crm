// WhatsApp Flows data-exchange encryption (Meta spec): RSA-OAEP(SHA-256) wrapped AES-128-GCM,
// response IV = bitwise NOT of request IV. Node built-ins only. Never logs key material.
import { constants, createCipheriv, createDecipheriv, createPrivateKey, privateDecrypt } from 'node:crypto'

export class FlowCryptoError extends Error {
  httpStatus: number
  constructor(message: string, httpStatus: number) { super(message); this.name = 'FlowCryptoError'; this.httpStatus = httpStatus }
}
export interface FlowEnvelope { encrypted_flow_data: string; encrypted_aes_key: string; initial_vector: string }

export function loadPrivateKey(pem: string | undefined, passphrase?: string) {
  if (!pem) throw new FlowCryptoError('flow private key not configured', 503)
  try { return createPrivateKey({ key: pem.replace(/\\n/g, '\n'), passphrase: passphrase || undefined }) }
  catch { throw new FlowCryptoError('flow private key invalid', 503) }
}

export function decryptFlowRequest(body: unknown, pem: string | undefined, passphrase?: string) {
  const b = body as Partial<FlowEnvelope> | null
  if (!b || typeof b.encrypted_flow_data !== 'string' || typeof b.encrypted_aes_key !== 'string' || typeof b.initial_vector !== 'string')
    throw new FlowCryptoError('malformed envelope', 400)
  const key = loadPrivateKey(pem, passphrase)
  try {
    const aesKey = privateDecrypt({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(b.encrypted_aes_key, 'base64'))
    const iv = Buffer.from(b.initial_vector, 'base64'); const data = Buffer.from(b.encrypted_flow_data, 'base64')
    if (aesKey.length !== 16 || iv.length !== 12 || data.length < 17) throw new Error('bad sizes')
    const d = createDecipheriv('aes-128-gcm', aesKey, iv); d.setAuthTag(data.subarray(data.length - 16))
    const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]).toString('utf8')
    return { payload: JSON.parse(plain) as Record<string, unknown>, aesKey, iv }
  } catch { throw new FlowCryptoError('decryption failed', 421) } // 421 makes Meta refresh the public key
}

export function encryptFlowResponse(response: unknown, aesKey: Buffer, iv: Buffer): string {
  const flipped = Buffer.from(iv.map((x) => ~x & 0xff))
  const c = createCipheriv('aes-128-gcm', aesKey, flipped)
  return Buffer.concat([c.update(JSON.stringify(response), 'utf8'), c.final(), c.getAuthTag()]).toString('base64')
}
