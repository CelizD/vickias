import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

/** AES-256-GCM. La clave (INTEGRATION_ENCRYPTION_KEY) son 32 bytes en hex (64 caracteres) o base64. */
export function parseKey(raw: string | undefined): Buffer | null {
  if (!raw) return null
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64')
  return key.length === 32 ? key : null
}

export function encryptSecret(plain: string, key: Buffer): string {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':')
}

export function decryptSecret(blob: string, key: Buffer): string {
  const [v, iv, tag, ct] = blob.split(':')
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('formato de secreto inválido')
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'))
  d.setAuthTag(Buffer.from(tag, 'base64'))
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8')
}
