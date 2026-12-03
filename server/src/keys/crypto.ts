import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

/**
 * Provider keys (BYOK) at rest: AES-256-GCM with a server-only secret (`PROVIDER_KEY_SECRET`,
 * 32 bytes, base64). Stored as `v1:<iv>:<tag>:<ciphertext>`, each part base64. The version
 * prefix leaves room to rotate the secret or the scheme later.
 * The key's owner (`user_id`) and provider are bound in as associated data, so a row copied to
 * another user or provider fails to decrypt.
 */

export function parseSecret(base64: string): Buffer {
  const key = Buffer.from(base64, 'base64')
  if (key.length !== 32) throw new Error('PROVIDER_KEY_SECRET must be 32 bytes, base64-encoded (e.g. `openssl rand -base64 32`)')
  return key
}

const aad = (userId: string, provider: string) => Buffer.from(`${userId}:${provider}`, 'utf8')

export function encryptProviderKey(secret: Buffer, userId: string, provider: string, plaintext: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secret, iv)
  cipher.setAAD(aad(userId, provider))
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), ct.toString('base64')].join(':')
}

/** Throws if the value was tampered with, belongs to another user or provider, or used another secret. */
export function decryptProviderKey(secret: Buffer, userId: string, provider: string, stored: string): string {
  const [version, iv, tag, ct] = stored.split(':')
  if (version !== 'v1' || !iv || !tag || ct === undefined) throw new Error('unknown provider key format')
  const decipher = createDecipheriv('aes-256-gcm', secret, Buffer.from(iv, 'base64'))
  decipher.setAAD(aad(userId, provider))
  decipher.setAuthTag(Buffer.from(tag, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString('utf8')
}
