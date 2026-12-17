import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { apply, resolveConfig, WeknoraClient } from '../dist/index.js'
import { startMockWeknora } from './helpers/mock-weknora.mjs'

const never = new AbortController().signal
const fakeKey = 'deployment-key-unused'
const token = 'delegated.access-for-test.abc'
const valid = baseUrl => ({ baseUrl, accessToken: token, expiresAt: Date.now() + 60_000, signal: never })
const session = service => ({ agent: { ctx: { get: name => name === 'enterpriseWeknora' ? service : undefined } }, signal: never })

function plugin(config = {}, service) {
  const tools = new Map()
  apply({ tools: { register: t => tools.set(t.name, t) }, get: name => name === 'enterpriseWeknora' ? service : undefined },
    { authMode: 'enterprise-session', apiKey: fakeKey, tenantId: 'fallback-tenant', ...config })
  return (tool, args, exec) => tools.get('weknora_' + tool).execute(args, exec)
}

async function server(t, handler) {
  const host = createServer(handler)
  await new Promise(resolve => host.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    host.closeAllConnections()
    return new Promise(resolve => host.close(resolve))
  })
  return `http://127.0.0.1:${host.address().port}/api/v1`
}

test('existing profiles default to API keys; enterprise configuration drops all instance credentials', () => {
  assert.equal(resolveConfig({}).authMode, 'api-key')
  const c = resolveConfig({ authMode: 'enterprise-session', apiKey: fakeKey, tenantId: 'x' })
  assert.equal(c.baseUrl, undefined)
  assert.equal(c.apiKey, undefined)
  assert.equal(c.tenantId, undefined)
  assert.throws(() => new WeknoraClient(c), /enterprise WeKnora authorization is required/)
  assert.throws(() => resolveConfig({ authMode: 'other' }), /authMode/)
  assert.throws(() => resolveConfig({ authMode: 'enterprise-session', baseUrl: 'http://corp.example.com' }), /baseUrl/)
})

test('every tool needs a DSH agent and its active authorization, even when an API key is configured', async t => {
  const mock = await startMockWeknora()
  t.after(() => mock.close())
  const run = plugin({ baseUrl: mock.url })
  const calls = [
    ['list_knowledge_bases', {}], ['search', { query: 'hi' }], ['read_document', { knowledge_id: 'doc-1' }],
    ['upload', { kb_id: 'a', file_path: 'test.txt' }], ['ask', { query: 'hi' }],
  ]
  for (const [tool, args] of calls) {
    await assert.rejects(run(tool, args, { signal: never }), /requires an active DSH agent/)
    await assert.rejects(run(tool, args, session()), /authorization service is unavailable/)
  }
  const overrides = [
    { baseUrl: mock.url + '/other/api/v1' }, { baseUrl: 'http://invalid.example/api/v1' },
    { baseUrl: 'https://u:p@kb.example/api/v1' }, { baseUrl: mock.url + '?query=1' },
    { expiresAt: Date.now() - 1 }, { expiresAt: Infinity }, { signal: AbortSignal.abort() },
    { signal: undefined }, { accessToken: token + '\r\nX-API-Key: inject' }, { accessToken: '' },
  ]
  for (const override of overrides) {
    await assert.rejects(run('list_knowledge_bases', {}, session({ authorize: () => ({ ...valid(mock.url), ...override }) })))
  }
  await assert.rejects(run('list_knowledge_bases', {}, session({ authorize() { throw Error(token) } })),
    error => !String(error).includes(token) && /authorization failed/.test(error.message))
  assert.equal(mock.requests.length, 0)
})

test('all WeKnora routes use the current delegated Bearer only, including multipart upload and SSE', async t => {
  const mock = await startMockWeknora()
  t.after(() => mock.close())
  const calls = []
  const exec = session({ authorize(agent, signal) { calls.push([agent, signal]); return valid(mock.url) } })
  const file = { attachmentId: 'id-1', name: 'hello.md', bytes: 1 }
  exec.agent.session = { deriveMessages: () => [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'file', attachment: file }] }] }
  const get = exec.agent.ctx.get
  exec.agent.ctx.get = name => name === 'attachments' ? { async *readFileStream() { yield Uint8Array.of(1) } } : get(name)
  const run = plugin({ baseUrl: mock.url }, { authorize() { throw Error('agent service must take priority') } })
  await run('list_knowledge_bases', {}, exec)
  await run('search', { query: '阈值' }, exec)
  await run('read_document', { knowledge_id: 'doc-retrieval-pipeline' }, exec)
  const upload = await run('upload', { kb_id: 'kb-product', attachment_name: file.name }, exec)
  assert.ok(upload.knowledge_id)
  const ask = await run('ask', { query: '阈值' }, exec)
  assert.ok(ask.answer)
  assert.equal(calls.length, 5)
  assert.ok(calls.every(([a, s]) => a === exec.agent && s === exec.signal))
  assert.ok(mock.requests.some(r => r.path.startsWith('/api/v1/knowledge-chat/')))
  assert.ok(mock.requests.some(r => r.path.endsWith('/knowledge/file')))
  for (const r of mock.requests) {
    assert.equal(r.headers.authorization, 'Bearer ' + token)
    assert.equal(r.headers['x-api-key'], undefined)
    assert.equal(r.headers['x-tenant-id'], undefined)
  }
})

test('parallel users and later membership changes never reuse another tool call’s KB scope', async t => {
  const scopes = { alice: ['a'], bob: ['b'] }
  const retrievals = []
  const api = await server(t, async (req, res) => {
    const user = req.headers.authorization.replace('Bearer delegated-', '')
    const route = new URL(req.url, 'http://localhost').pathname
    const raw = []
    for await (const chunk of req) raw.push(chunk)
    let data
    if (route.endsWith('/knowledge-bases')) data = scopes[user].map(id => ({ id }))
    else {
      data = []
      if (route.endsWith('/knowledge-search')) retrievals.push([user, JSON.parse(Buffer.concat(raw)).knowledge_base_ids])
    }
    res.end(JSON.stringify({ success: true, data }))
  })
  const service = { authorize: agent => ({ ...valid(api), accessToken: 'delegated-' + agent.user }) }
  const run = plugin({ knowledgeBaseIds: ['a', 'b'] }, service)
  const search = user => run('search', { query: 'q' }, { agent: { user }, signal: never })
  const [a, b] = await Promise.all([search('alice'), search('bob')])
  assert.deepEqual(a.knowledge_base_ids, ['a'])
  assert.deepEqual(b.knowledge_base_ids, ['b'])
  scopes.bob = ['a']
  assert.deepEqual((await search('bob')).knowledge_base_ids, ['a'])
  assert.deepEqual(retrievals.sort(), [['alice', ['a']], ['bob', ['a']], ['bob', ['b']]])
})

test('JSON, multipart, and SSE refuse redirects before forwarding any bytes or credential', async t => {
  let redirected = 0
  const destination = await server(t, (_req, res) => { redirected++; res.end() })
  const baseUrl = await server(t, (_req, res) => {
    res.writeHead(307, { Location: destination }); res.end()
  })
  const client = new WeknoraClient(resolveConfig({ authMode: 'enterprise-session' }), valid(baseUrl))
  const denied = { name: 'WeknoraApiError', status: 307 }
  await assert.rejects(client.listKnowledgeBases(never), denied)
  await assert.rejects(client.uploadFile('a', new Blob(['private']), 'a.txt', never), denied)
  await assert.rejects(client.ask({ sessionId: 's', query: 'x', knowledgeBaseIds: [], webSearch: false }, never), denied)
  assert.equal(redirected, 0)
})

test('revocation interrupts an active SSE answer and token expiry interrupts pending JSON', async t => {
  const revoke = new AbortController()
  let started
  const streaming = new Promise(resolve => { started = resolve })
  const baseUrl = await server(t, (req, res) => {
    if (req.url.includes('/knowledge-chat/')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: {"response_type":"answer","content":"pending"}\n\n')
      started()
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.write('{"data":')
    }
  })
  const c = resolveConfig({ authMode: 'enterprise-session' })
  const client = new WeknoraClient(c, { ...valid(baseUrl), signal: revoke.signal })
  const pending = client.ask({ sessionId: 's', query: 'x', knowledgeBaseIds: [], webSearch: false }, never)
  await streaming
  revoke.abort()
  await assert.rejects(pending)
  await assert.rejects(client.listKnowledgeBases(never), /revoked/)
  const expiring = new WeknoraClient(c, { ...valid(baseUrl), expiresAt: Date.now() + 100 })
  await assert.rejects(expiring.listKnowledgeBases(never))
})

test('backend and SSE errors redact the delegated token', async t => {
  const baseUrl = await server(t, (req, res) => {
    if (req.url.includes('/knowledge-chat/')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end('data: ' + JSON.stringify({ response_type: 'error', content: token }) + '\n\n')
    } else {
      res.writeHead(403); res.end(JSON.stringify({ message: 'Failed ' + token }))
    }
  })
  const run = plugin()
  const exec = session({ authorize: () => valid(baseUrl) })
  for (const [tool, args] of [['list_knowledge_bases', {}], ['ask', { query: 'q', session_id: 's', knowledge_base_ids: ['a'] }]]) {
    await assert.rejects(run(tool, args, exec), e => e.message.includes('[redacted]') && !e.message.includes(token))
  }
})

test('WeKnora denials for another user’s document or chat propagate without trying an instance key', async t => {
  const credentials = []
  const api = await server(t, (req, res) => {
    credentials.push({ token: req.headers.authorization, key: req.headers['x-api-key'] })
    res.writeHead(403)
    res.end(JSON.stringify({ message: 'Forbidden' }))
  })
  const run = plugin()
  const exec = session({ authorize: () => valid(api) })
  for (const [tool, args] of [
    ['read_document', { knowledge_id: 'other-document' }],
    ['ask', { query: 'q', session_id: 'other-session', knowledge_base_ids: ['my-kb'] }],
  ]) await assert.rejects(run(tool, args, exec), { name: 'WeknoraApiError', status: 403 })
  assert.ok(credentials.length >= 2)
  assert.ok(credentials.every(r => r.token === 'Bearer ' + token && !r.key))
})

test('a private default upload destination is neither revealed nor used by another department', async t => {
  let uploads = 0
  const api = await server(t, (req, res) => {
    if (req.method === 'POST') uploads++
    res.end(JSON.stringify({ success: true, data: [{ id: 'my-kb' }] }))
  })
  const run = plugin({ knowledgeBaseIds: ['finance-private'] })
  const exec = session({ authorize: () => valid(api) })
  await assert.rejects(run('upload', { file_path: 'a.md' }, exec),
    e => e.message.includes('not available') && !e.message.includes('finance-private'))
  assert.equal(uploads, 0)
})

test('a long Bearer echoed by a text proxy is redacted before the failure is shortened', async t => {
  const longToken = 's'.repeat(340) + 'delegate'
  const api = await server(t, (_req, res) => {
    res.writeHead(502)
    res.end('Proxy rejected Bearer ' + longToken)
  })
  const run = plugin()
  const exec = session({ authorize: () => ({ ...valid(api), accessToken: longToken }) })
  await assert.rejects(run('list_knowledge_bases', {}, exec),
    e => e.message.includes('[redacted]') && !e.message.includes(longToken.slice(0, 20)))
})
