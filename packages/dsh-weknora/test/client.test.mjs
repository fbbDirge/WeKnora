import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { after, test } from 'node:test'

import { WeknoraApiError, WeknoraClient } from '../dist/client.js'
import { resolveConfig } from '../dist/config.js'
import { startMockWeknora } from './helpers/mock-weknora.mjs'

const never = new AbortController().signal

/** Start a mock backend and a client wired to it, closed after the test file. */
async function harness(overrides = {}, mockOptions = {}) {
  const mock = await startMockWeknora(mockOptions)
  after(() => mock.close())
  const config = resolveConfig({ baseUrl: mock.url, ...overrides })
  return { mock, client: new WeknoraClient(config), config }
}

test('lists knowledge bases and sends the API key header', async () => {
  const { mock, client } = await harness({ apiKey: 'secret-key' }, { apiKey: 'secret-key' })
  const bases = await client.listKnowledgeBases(never)
  assert.deepEqual(bases.map(base => base.id), ['kb-product', 'kb-ops'])
  assert.equal(mock.requests.at(-1).headers['x-api-key'], 'secret-key')
})

test('a rejected credential surfaces the status and the server reason', async () => {
  const { client } = await harness({ apiKey: 'wrong-key' }, { apiKey: 'right-key' })
  await assert.rejects(client.listKnowledgeBases(never), error => {
    assert.ok(error instanceof WeknoraApiError)
    assert.equal(error.status, 401)
    assert.match(error.message, /HTTP 401: invalid api key/)
    return true
  })
})

test('upload sends the original bytes and filename in one authenticated multipart write', async () => {
  const { mock, client } = await harness(
    { apiKey: 'editor-key', tenantId: 'tenant-1' }, { apiKey: 'editor-key', forbidPublicResourceUrls: true },
  )
  const bytes = Buffer.from([0, 255, 13, 10, 128])
  const doc = await client.uploadFile('kb-product', new Blob([bytes]), '编辑稿.pdf', never)
  assert.equal(doc.id, 'doc-uploaded')
  assert.equal(doc.file_name, '编辑稿.pdf')
  assert.equal(doc.knowledge_base_id, 'kb-product')
  assert.equal(doc.parse_status, 'pending')
  assert.equal(mock.requests.length, 1)
  const [request] = mock.requests
  assert.equal(request.method, 'POST')
  assert.equal(request.path, '/api/v1/knowledge-bases/kb-product/knowledge/file')
  assert.deepEqual(request.query, {})
  assert.match(request.headers['content-type'], /^multipart\/form-data; boundary=/)
  assert.equal(request.headers['x-api-key'], 'editor-key')
  assert.equal(request.headers['x-tenant-id'], 'tenant-1')
  assert.deepEqual(request.body, { file: { name: '编辑稿.pdf', bytes }, channel: 'api' })
})

test('upload propagates upstream refusals and duplicate conflicts without retrying or exposing the key', async (t) => {
  const config = resolveConfig({ baseUrl: 'http://example.invalid', apiKey: 'private-key' })
  const client = new WeknoraClient(config)
  for (const [status, payload, expected] of [
    [401, { error: { message: 'invalid key private-key' } }, /invalid key \[redacted\]/],
    [403, { error: { message: 'no permission for resource_urls=public' } }, /no permission/],
    [409, { message: 'File already exists: x.md', code: 'duplicate_file', data: { id: 'existing' } }, /File already exists/],
    [413, { message: 'too large' }, /too large/],
    [500, { message: 'storage unavailable' }, /storage unavailable/],
  ]) {
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ success: false, ...payload }, { status }))
    await assert.rejects(client.uploadFile('kb', new Blob(['abc']), 'x.md'), error => {
      assert.ok(error instanceof WeknoraApiError)
      assert.equal(error.status, status)
      assert.match(error.message, expected)
      assert.doesNotMatch(error.message, /private-key/)
      return true
    })
    assert.equal(fetch.mock.callCount(), 1)
    fetch.mock.restore()
  }
})

test('upload requires explicit success and a document ID', async (t) => {
  const client = new WeknoraClient(resolveConfig({ baseUrl: 'http://example.invalid' }))
  for (const [body, expected] of [
    ['not JSON', /non-JSON/],
    ['{"success":true,"data":{}}', /document ID/],
    ['{"data":{"id":"fake"}}', /document ID/],
    ['{"success":false,"message":"rejected"}', /rejected/],
  ]) {
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(body))
    await assert.rejects(client.uploadFile('kb', new Blob(['abc']), 'x.md'), expected)
    fetch.mock.restore()
  }
})

test('requests with a configured key stop at the configured API, including file uploads and chat', async t => {
  const paths = []
  const server = createServer((request, response) => {
    paths.push(request.url)
    if (request.url === '/other') response.writeHead(200)
    else response.writeHead(307, { Location: '/other' })
    response.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const client = new WeknoraClient(resolveConfig({ baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'key' }))
  await assert.rejects(client.uploadFile('kb', new Blob(['abc']), 'x.md'), { name: 'WeknoraApiError', status: 307 })
  await assert.rejects(client.listKnowledgeBases(never), { name: 'WeknoraApiError', status: 307 })
  await assert.rejects(client.ask({ sessionId: 'current', query: 'test', knowledgeBaseIds: [], webSearch: false }, never),
    { name: 'WeknoraApiError', status: 307 })
  assert.deepEqual(paths.map(path => path.split('?')[0]), [
    '/api/v1/knowledge-bases/kb/knowledge/file', '/api/v1/knowledge-bases', '/api/v1/knowledge-chat/current',
  ])
})

test('upload observes caller cancellation and the configured deadline while waiting for the response', async t => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.write('{"success":')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    return new Promise(resolve => server.close(resolve))
  })
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const client = new WeknoraClient(resolveConfig({ baseUrl, requestTimeoutMs: 100 }))
  await assert.rejects(client.uploadFile('kb', new Blob(['abc']), 'x.md'), /timed out/)
  await assert.rejects(client.uploadFile('kb', new Blob(['abc']), 'x.md', AbortSignal.abort()), /cancelled/)
})

test('search posts the documented body and returns ranked hits', async () => {
  const { mock, client } = await harness()
  const results = await client.search(
    { query: '混合检索 的 阈值 是多少', knowledgeBaseIds: ['kb-product'], knowledgeIds: [] },
    never,
  )
  assert.ok(results.length > 0)
  assert.equal(mock.requests.at(-1).path, '/api/v1/knowledge-search')
  assert.deepEqual(mock.requests.at(-1).body.knowledge_base_ids, ['kb-product'])
  assert.ok(results[0].score >= results.at(-1).score)
})

test('resourceUrls=public is forwarded as a query parameter', async () => {
  const { mock, client } = await harness({ resourceUrls: 'public' })
  await client.listKnowledgeBases(never)
  assert.equal(mock.requests.at(-1).query.resource_urls, 'public')
})

test('resourceUrls defaults to public so figures are loadable', async () => {
  const { mock, client } = await harness()
  await client.listKnowledgeBases(never)
  assert.equal(mock.requests.at(-1).query.resource_urls, 'public')
})

test('handle mode omits the resource_urls query parameter', async () => {
  const { mock, client } = await harness({ resourceUrls: 'handle' })
  await client.listKnowledgeBases(never)
  assert.equal(mock.requests.at(-1).query.resource_urls, undefined)
})

test('a knowledge-base-restricted key falls back from public URLs to handles', async () => {
  const { mock, client } = await harness({}, { forbidPublicResourceUrls: true })
  const bases = await client.listKnowledgeBases(never)
  assert.equal(bases.length, 2)
  assert.equal(mock.requests[0].query.resource_urls, 'public')
  assert.equal(mock.requests[1].query.resource_urls, undefined)
  await client.listKnowledgeBases(never)
  assert.equal(mock.requests.at(-1).query.resource_urls, undefined, 'later calls must not retry public mode')
})

test('chunk pages carry their pagination envelope', async () => {
  const { client } = await harness()
  const page = await client.listChunks({ knowledgeId: 'doc-retrieval-pipeline', page: 1, pageSize: 2 }, never)
  assert.equal(page.total, 3)
  assert.equal(page.chunks.length, 2)
  assert.equal(page.pageSize, 2)
})

test('ask creates a session, streams the answer, and collects citations', async () => {
  const { mock, client } = await harness()
  const sessionId = await client.createSession('dsh: 阈值', never)
  const answer = await client.ask(
    { sessionId, query: '默认的检索阈值是多少', knowledgeBaseIds: ['kb-product'], agentId: undefined, webSearch: false },
    never,
  )
  assert.equal(answer.sessionId, 'session-mock-1')
  assert.match(answer.answer, /vector_threshold|向量/)
  assert.ok(answer.references.length > 0)
  assert.deepEqual(answer.toolCalls, [])
  assert.equal(mock.requests.at(-1).path, `/api/v1/knowledge-chat/${sessionId}`)
  assert.equal(mock.requests.at(-1).body.channel, 'api')
})

test('an agent id routes to agent-chat and reports the server-side tools', async () => {
  const { mock, client } = await harness()
  const answer = await client.ask(
    { sessionId: 's1', query: '部署方式有哪些', knowledgeBaseIds: [], agentId: 'agent-9', webSearch: true },
    never,
  )
  assert.equal(mock.requests.at(-1).path, '/api/v1/agent-chat/s1')
  assert.equal(mock.requests.at(-1).body.agent_id, 'agent-9')
  assert.equal(mock.requests.at(-1).body.agent_enabled, true)
  assert.equal(mock.requests.at(-1).body.web_search_enabled, true)
  assert.deepEqual(answer.toolCalls, ['knowledge_search'])
})

test('a streamed error event becomes a failed call, not an empty answer', async () => {
  const { client } = await harness({}, { streamError: true })
  await assert.rejects(
    client.ask({ sessionId: 's1', query: 'x', knowledgeBaseIds: [], agentId: undefined, webSearch: false }, never),
    /streamed an error: model provider unavailable/,
  )
})

// A stream that stops before `complete` was cut short. Returning what arrived
// would present a truncated answer to the model as a whole one.
test('a stream that ends before completing becomes a failed call', async () => {
  const { client } = await harness({}, { streamTruncated: true })
  await assert.rejects(
    client.ask(
      { sessionId: 's1', query: '默认的检索阈值是多少', knowledgeBaseIds: ['kb-product'], agentId: undefined, webSearch: false },
      never,
    ),
    /ended before WeKnora completed the answer/,
  )
})

test('caller cancellation aborts an in-flight call', async () => {
  const { client } = await harness()
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(client.listKnowledgeBases(controller.signal), /the call was cancelled/)
})

test('an unreachable backend reports a transport failure', async () => {
  const client = new WeknoraClient(resolveConfig({ baseUrl: 'http://127.0.0.1:1/api/v1', requestTimeoutMs: 1000 }))
  await assert.rejects(client.listKnowledgeBases(never), WeknoraApiError)
})
