import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

/** AES-256-GCM. La clave (INTEGRATION_ENCRYPTION_KEY) son 32 bytes en hex (64 caracteres) o base64. */
export function parseKey(raw: string | undefined): Buffer | null {
  if (!raw) return null
  const s = raw.trim()
  if (/^[0-9a-f]{64}$/i.test(s)) return Buffer.from(s, 'hex')
  if (/^[A-Za-z0-9+/]{43}=?$/.test(s) || /^[A-Za-z0-9+/]{42}==$/.test(s)) {
    const key = Buffer.from(s, 'base64')
    return key.length === 32 ? key : null
  }
  return null
}

export function encryptSecret(plain: string, key: Buffer): string {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':')
}

export function decryptSecret(blob: string, key: Buffer): string {
  const parts = blob.split(':')
  if (parts.length !== 4) throw new Error('formato de secreto inválido')
  const [v, iv, tag, ct] = parts
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('formato de secreto inválido')
  const ivBuf = Buffer.from(iv, 'base64')
  const tagBuf = Buffer.from(tag, 'base64')
  if (ivBuf.length !== 12 || tagBuf.length !== 16) throw new Error('formato de secreto inválido')
  const d = createDecipheriv('aes-256-gcm', key, ivBuf, { authTagLength: 16 })
  d.setAuthTag(tagBuf)
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8')
}
