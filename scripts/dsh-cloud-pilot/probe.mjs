import { networkInterfaces } from 'node:os'
import { strict as assert } from 'node:assert'
const origin = 'http://127.0.0.1:3080'
async function get(path) {
  return fetch(origin + path, { redirect: 'manual', signal: AbortSignal.timeout(4000) })
}
try {
  assert.deepEqual(Object.keys(networkInterfaces()), ['lo'])
  assert.notEqual(process.getuid(), 0)
  const root = await get('/')
  assert.equal(root.status, 303)
  assert.equal(new URL(root.headers.get('location'), origin).pathname, '/enterprise-auth/')
  const login = await get('/enterprise-auth/')
  assert.equal(login.status, 200)
  assert.match(await login.text(), /DeepSeek Harness/)
  const sess = await get('/enterprise-auth/session')
  assert.equal((await sess.json()).authenticated, false)
  const config = await (await get('/enterprise-auth/config')).json()
  assert.equal(config.defaultOrigin,'https://aihub.jianxindata.com')
  assert.ok(!config.allowCustomOrigin)
  const api = await get('/api/credentials/describe')
  assert.equal(api.status, 401)
  console.log('OK: loopback only, non-root, enterprise login, protected API.')
} catch (error) {
  console.error('Pilot check failed', error.code || error.name, error.stack?.match(/probe\.mjs:\d+/)?.[0])
  process.exitCode = 1
}
