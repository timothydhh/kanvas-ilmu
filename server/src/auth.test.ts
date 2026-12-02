import { beforeAll, describe, expect, it } from 'vitest'
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose'
import type { CryptoKey, JWK } from 'jose'
import { createApp } from './app'
import { supabaseVerifier } from './auth'
import type { VerifyToken } from './auth'
import { loadConfig } from './config'

const SUPABASE_URL = 'https://test-ref.supabase.co'
const ISSUER = `${SUPABASE_URL}/auth/v1`
const USER = '11111111-1111-1111-1111-111111111111'

let privateKey: CryptoKey
let otherKey: CryptoKey
let verify: VerifyToken

/** A token shaped like Supabase Auth's access tokens. */
async function token(claims: Record<string, unknown> = {}, opts: { key?: CryptoKey; issuer?: string; audience?: string; exp?: string | number } = {}) {
  return new SignJWT({ role: 'authenticated', email: 'alice@example.com', ...claims })
    .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
    .setSubject(typeof claims.sub === 'string' ? claims.sub : USER)
    .setIssuer(opts.issuer ?? ISSUER)
    .setAudience(opts.audience ?? 'authenticated')
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? '1h')
    .sign(opts.key ?? privateKey)
}

beforeAll(async () => {
  const pair = await generateKeyPair('ES256')
  privateKey = pair.privateKey
  otherKey = (await generateKeyPair('ES256')).privateKey
  const jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256' }
  verify = supabaseVerifier({ supabaseUrl: SUPABASE_URL, keys: createLocalJWKSet({ keys: [jwk] }) })
})

const config = loadConfig({ NODE_ENV: 'test' })
const me = (verifyToken: VerifyToken | null, authorization?: string) =>
  createApp(config, { verifyToken }).request('/me', { headers: authorization ? { Authorization: authorization } : {} })

describe('GET /me', () => {
  it('returns the signed-in user', async () => {
    const res = await me(verify, `Bearer ${await token()}`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ id: USER, email: 'alice@example.com' })
  })

  it('requires a bearer token', async () => {
    for (const header of [undefined, 'Basic abc', 'Bearer']) {
      const res = await me(verify, header)
      expect(res.status).toBe(401)
      expect(await res.json()).toMatchObject({ kind: 'api_error', code: 'unauthorized' })
    }
  })

  it('answers 401 when sign-in is not configured', async () => {
    const res = await me(null, `Bearer ${await token()}`)
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ message: 'sign-in is not configured on this server' })
  })
})

describe('supabaseVerifier', () => {
  const rejects = async (t: string, message: RegExp) => {
    const res = await me(verify, `Bearer ${t}`)
    expect(res.status).toBe(401)
    expect(((await res.json()) as { message: string }).message).toMatch(message)
  }

  it('rejects a token signed by another key', async () => {
    await rejects(await token({}, { key: otherKey }), /invalid access token/)
  })

  it('rejects another project, another audience, and garbage', async () => {
    await rejects(await token({}, { issuer: 'https://other.supabase.co/auth/v1' }), /invalid/)
    await rejects(await token({}, { audience: 'something-else' }), /invalid/)
    await rejects('not.a.jwt', /invalid/)
  })

  it('reports expired sessions distinctly', async () => {
    await rejects(await token({}, { exp: Math.floor(Date.now() / 1000) - 60 }), /session expired/)
  })

  it('never accepts the anon or service_role keys as a user', async () => {
    await rejects(await token({ role: 'anon' }), /not a user session/)
    await rejects(await token({ role: 'service_role' }), /not a user session/)
  })

  it('rejects alg=none and HS256 tokens when expecting signing keys', async () => {
    const p = (await token()).split('.')[1]
    const none = `${Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')}.${p}.`
    await rejects(none, /invalid/)
    const hs = await new SignJWT({ role: 'authenticated' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(USER)
      .setIssuer(ISSUER)
      .setAudience('authenticated')
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('x'.repeat(32)))
    await rejects(hs, /invalid/)
  })

  it('supports legacy HS256 projects with a shared secret', async () => {
    const secret = new TextEncoder().encode('a-legacy-jwt-secret-that-is-long-enough')
    const legacy = supabaseVerifier({ supabaseUrl: `${SUPABASE_URL}/`, keys: secret })
    const t = await new SignJWT({ role: 'authenticated', email: 'bob@example.com' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(USER)
      .setIssuer(ISSUER)
      .setAudience('authenticated')
      .setExpirationTime('1h')
      .sign(secret)
    await expect(legacy(t)).resolves.toMatchObject({ id: USER, email: 'bob@example.com' })
  })
})

describe('config', () => {
  it('requires SUPABASE_URL in production', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/SUPABASE_URL/)
    expect(loadConfig({ NODE_ENV: 'production', SUPABASE_URL }).SUPABASE_URL).toBe(SUPABASE_URL)
  })
})
