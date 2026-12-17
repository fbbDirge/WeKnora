import assert from 'node:assert/strict'
import test from 'node:test'
import { readEnterpriseConnection } from '../client-src/enterprise-connection.js'

test('settings read the signed-in enterprise address on the local DSH mount', async t => {
  const page = 'https://client.example/apps/dsh/enterprise-auth/'
  const origin = 'https://client.example'
  const baseUrl = 'https://knowledge.example/tenant/api/v1'
  const expiresAt = Date.now() + 60_000
  let session = { authenticated: true, expiresAt, weknora: { baseUrl, authorizationReady: false } }
  const send = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.href, page + 'session')
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.cache, 'no-store')
    return Response.json(session)
  })
  assert.deepEqual(await readEnterpriseConnection('https://other.example/enterprise-auth/', origin), { status: 'unavailable' })
  assert.equal(send.mock.callCount(), 0)
  assert.deepEqual(await readEnterpriseConnection(page, origin), { status: 'resolved', baseUrl, expiresAt, authorizationReady: false })
  session = { authenticated: true, expiresAt }
  assert.deepEqual(await readEnterpriseConnection(page, origin), { status: 'unconfigured', expiresAt })
  session = { authenticated: true, expiresAt: 0, weknora: { baseUrl } }
  assert.deepEqual(await readEnterpriseConnection(page, origin), { status: 'signedOut' })
})
