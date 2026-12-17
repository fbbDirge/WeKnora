import assert from 'node:assert/strict'
import { generateKeyPairSync, verify } from 'node:crypto'
import test from 'node:test'
import { createWeknoraGrantIssuer } from '../enterprise/issue-grant.mjs'

test('the IdP signs for the authenticated employee and configured audience, bounded by the enterprise session', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const baseUrl = 'https://kb.example/api/v1'
  const issue = createWeknoraGrantIssuer({ issuer: 'https://id.example', baseUrl, enterpriseCode: 'corp', appCode: 'DSH', privateKey })
  const session = { tenant: { code: 'corp' }, appCode: 'DSH', user: { id: 'employee-42' }, expiresAt: Date.now() + 60000 }
  const request = { baseUrl, audience: 'weknora', userId: 'another-user' }
  const grant = issue(session, request)
  const [prefix, header, payload, signature] = grant.accessToken.split('.')
  assert.equal(prefix, 'dsh1')
  assert.equal(verify(null, Buffer.from(header + '.' + payload), publicKey, Buffer.from(signature, 'base64url')), true)
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
  assert.equal(claims.sub, 'employee-42')
  assert.equal(claims.aud, baseUrl)
  assert.equal(grant.expiresAt, claims.exp * 1000)
  assert.ok(grant.expiresAt <= session.expiresAt)
  assert.throws(() => issue({ ...session, expiresAt: Date.now() - 1 }, request))
  assert.throws(() => issue(session, { ...request, baseUrl: 'https://other.example/api/v1' }))
  assert.throws(() => issue({ ...session, appCode: 'other' }, request))
})
