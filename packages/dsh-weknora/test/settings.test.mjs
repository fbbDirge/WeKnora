import assert from 'node:assert/strict'
import test from 'node:test'
import { Config, apply } from '../dist/index.js'
import { resolveSettings } from '../dist/settings.js'

const original = { baseUrl: 'https://first.example', apiKey: 'key-for-first' }
const second = 'https://second.example'
const replacement = JSON.stringify([second, 'key-for-second'])

test('profile credential edits remain scoped to their original API roots, including after reload', () => {
  const read = fields => resolveSettings(Config({ ...original, ...fields }))
  assert.equal(read({}).apiKey, original.apiKey)
  assert.equal(read({ endpoint: original.baseUrl + '/api/v1/' }).apiKey, original.apiKey)
  assert.equal(read({ endpoint: second }).apiKey, undefined)
  assert.equal(read({ endpoint: second, credential: replacement }).apiKey, 'key-for-second')
  assert.equal(read({ endpoint: second + '/other', credential: replacement }).apiKey, undefined)
  assert.equal(read({ endpoint: '', credential: replacement }).apiKey, undefined)
  assert.equal(read({ endpoint: '', credential: '' }).apiKey, undefined)
  assert.equal(read({ authMode: 'enterprise-session', endpoint: second, credential: replacement }).apiKey, undefined)
  assert.equal(resolveSettings(Config({ authMode: 'enterprise-session' })).baseUrl, undefined)
  assert.equal(Config.dict.credential.meta.role, 'secret')
  assert.equal(Config.dict.apiKey.meta.role, 'secret')
  assert.ok(!Config.dict.apiKey.meta.volatile && !Config.dict.baseUrl.meta.volatile)
})

test('invalid edits report the field without reflecting the API key', () => {
  for (const endpoint of ['https://user:password@first.example', 'https://first.example?key=private', 'file:///tmp/']) {
    assert.throws(() => resolveSettings({ ...original, endpoint }), /service address/)
  }
  for (const credential of ['private-test-key', JSON.stringify([second, 'invalid\nkey'])]) {
    assert.throws(() => resolveSettings({ ...original, credential }),
      error => error.message.includes('saved API key') && !error.message.includes(credential))
  }
})

test('tool handles and model metadata use the latest settings after a live edit', async t => {
  const tools = new Map(), handlers = new Map(), fiber = {}
  const fields = { ...original, endpoint: '', knowledgeBaseIds: ['first-kb'] }
  const row = Object.fromEntries(Object.keys(fields).map(key => [key, { get: () => fields[key] }]))
  row.credential = { get: () => fields.credential }
  apply({ fiber, on: (name, callback) => handlers.set(name, callback),
    tools: { register: definition => tools.set(definition.name, definition) } }, row)

  const seen = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push([new URL(url).origin, new Headers(init.headers).get('X-API-Key')])
    return Response.json({ success: true, data: [] })
  })
  const list = tools.get('weknora_list_knowledge_bases')
  const search = tools.get('weknora_search')
  const run = () => list.execute({}, { signal: new AbortController().signal })
  await run()
  assert.match(search.description, /first-kb/)
  const candidate = { ...fields, endpoint: second, knowledgeBaseIds: ['second-kb'], credential: replacement }
  assert.equal(handlers.get('internal/config')(fiber, () => candidate), candidate)
  Object.assign(fields, candidate)
  handlers.get('loader/volatile-update')()
  await run()
  assert.match(search.description, /second-kb/)
  assert.deepEqual(seen, [[original.baseUrl, original.apiKey], [second, 'key-for-second']])
})

test('live validation waits for DSH to interpolate the shipped configuration expressions', () => {
  const fiber = {}
  // Cordis wraps earlier internal/config listeners around newer ones. In the
  // shipped bundle the authMode row reaches the loader as an !!js expression.
  const hooks = [(_fiber, next) => Config({ ...next(), authMode: 'api-key' })]
  const ctx = { fiber, tools: { register() {} }, on(event, listener, options) {
    if (event === 'internal/config') hooks[options?.prepend ? 'unshift' : 'push'](listener)
  } }
  apply(ctx, Config(original))
  const raw = { ...original, authMode: { __jsExpr: 'process.env.WEKNORA_AUTH_MODE' }, endpoint: second, credential: replacement }
  const candidate = hooks.reduceRight((next, hook) => () => hook(fiber, next), () => raw)()
  assert.equal(resolveSettings(candidate).apiKey, 'key-for-second')
})
