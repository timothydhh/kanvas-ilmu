import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config'
import { decryptProviderKey, encryptProviderKey, parseSecret } from './crypto'

describe('provider key encryption', () => {
  const secret = randomBytes(32)

  it('round-trips, with a fresh IV each time', () => {
    const a = encryptProviderKey(secret, 'u1', 'anthropic', 'sk-ant-123')
    const b = encryptProviderKey(secret, 'u1', 'anthropic', 'sk-ant-123')
    expect(a).not.toBe(b)
    expect(a).not.toContain('sk-ant')
    expect(decryptProviderKey(secret, 'u1', 'anthropic', a)).toBe('sk-ant-123')
  })

  it('fails for another user, provider, secret, or a tampered value', () => {
    const v = encryptProviderKey(secret, 'u1', 'anthropic', 'sk-ant-123')
    expect(() => decryptProviderKey(secret, 'u2', 'anthropic', v)).toThrow()
    expect(() => decryptProviderKey(secret, 'u1', 'openai', v)).toThrow()
    expect(() => decryptProviderKey(randomBytes(32), 'u1', 'anthropic', v)).toThrow()
    const parts = v.split(':')
    parts[3] = Buffer.from('tampered').toString('base64')
    expect(() => decryptProviderKey(secret, 'u1', 'anthropic', parts.join(':'))).toThrow()
    expect(() => decryptProviderKey(secret, 'u1', 'anthropic', 'plain-text')).toThrow(/format/)
  })

  it('accepts only a 32-byte base64 secret', () => {
    expect(parseSecret(secret.toString('base64'))).toHaveLength(32)
    expect(() => parseSecret(randomBytes(16).toString('base64'))).toThrow(/32 bytes/)
    expect(() => loadConfig({ NODE_ENV: 'test', PROVIDER_KEY_SECRET: 'short' })).toThrow()
    expect(loadConfig({ NODE_ENV: 'test', PROVIDER_KEY_SECRET: secret.toString('base64') }).PROVIDER_KEY_SECRET).toBeDefined()
  })
})
