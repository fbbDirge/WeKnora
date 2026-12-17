import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { apply, Config } from '../dist/index.js'
import { WeknoraClient } from '../dist/client.js'
import { registerWeKnoraPanelApi } from '../dist/panel-api.js'

async function startServer(handler) {
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

async function readBody(req) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  return Buffer.concat(chunks)
}

function createMockPanelHost({ ctx = {}, getConfig, getApiKeyClient, peer = { principal: { kind: 'owner' } } }) {
  const routes = new Map()
  let currentPeer = peer
  const webServer = {
    protocol: 'http:',
    register(route) {
      routes.set(route.path, route.handler)
      return () => routes.delete(route.path)
    },
  }
  const dispose = registerWeKnoraPanelApi(ctx, webServer, { getConfig, getApiKeyClient })
  return {
    webServer,
    routes,
    setPeer(next) { currentPeer = next },
    async start() {
      const srv = await startServer(async (req, res) => {
        const pathname = new URL(req.url, 'http://127.0.0.1').pathname
        const handler = routes.get(pathname)
        if (!handler) { res.writeHead(404); res.end('not found'); return }
        await handler(req, res, currentPeer)
      })
      return {
        ...srv,
        close: async () => { dispose(); await srv.close() },
      }
    },
  }
}

test('panel API enforces owner auth, CSRF headers, origin checks, and 503 when unconfigured', async t => {
  const host = createMockPanelHost({
    getConfig: () => ({ authMode: 'api-key', knowledgeBaseIds: [], maxUploadBytes: 1024 * 1024 }),
    getApiKeyClient: () => undefined,
  })
  const srv = await host.start()
  t.after(() => srv.close())

  // 1. Unconfigured returns 503
  let res = await fetch(`${srv.baseUrl}/weknora-panel/api/knowledge-bases`)
  assert.equal(res.status, 503)

  // 2. Missing peer returns 401
  host.setPeer(undefined)
  res = await fetch(`${srv.baseUrl}/weknora-panel/api/knowledge-bases`)
  assert.equal(res.status, 401)

  // 3. Non-owner peer returns 403
  host.setPeer({ principal: { kind: 'guest' } })
  res = await fetch(`${srv.baseUrl}/weknora-panel/api/knowledge-bases`)
  assert.equal(res.status, 403)

  // 4. Mutation without custom header / wrong origin / cross-site returns 403
  host.setPeer({ principal: { kind: 'owner' } })
  res = await fetch(`${srv.baseUrl}/weknora-panel/api/manual`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kb_id: 'kb-1', title: 'T', content: 'C' }),
  })
  assert.equal(res.status, 403)

  res = await fetch(`${srv.baseUrl}/weknora-panel/api/manual`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-DSH-Weknora-Panel': '1',
      Origin: 'https://evil.example',
    },
    body: JSON.stringify({ kb_id: 'kb-1', title: 'T', content: 'C' }),
  })
  assert.equal(res.status, 403)

  res = await fetch(`${srv.baseUrl}/weknora-panel/api/manual`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-DSH-Weknora-Panel': '1',
      'Sec-Fetch-Site': 'cross-site',
    },
    body: JSON.stringify({ kb_id: 'kb-1', title: 'T', content: 'C' }),
  })
  assert.equal(res.status, 403)

  // 5. Wrong HTTP method returns 405
  res = await fetch(`${srv.baseUrl}/weknora-panel/api/knowledge-bases`, { method: 'POST' })
  assert.equal(res.status, 405)
})

test('panel API full read/upload/create/edit/chunk/reparse/delete/search flow works end-to-end', async t => {
  const seen = []
  let chunkStatusMode = 'ok'

  const upstream = await startServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const raw = await readBody(req)
    const contentType = req.headers['content-type'] || ''
    const body = contentType.includes('application/json') && raw.length ? JSON.parse(raw.toString('utf8')) : raw.toString('utf8')
    seen.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), apiKey: req.headers['x-api-key'], body })

    const send = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(data))
    }

    if (req.method === 'GET' && url.pathname === '/api/v1/knowledge-bases') {
      return send(200, { success: true, data: [{ id: 'kb-1', name: '销售知识库', knowledge_count: 2 }, { id: 'kb-hidden', name: '隐藏库' }] })
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/knowledge-bases/kb-1/knowledge') {
      return send(200, {
        success: true,
        data: [{ id: 'doc-1', title: '售后规范', type: 'manual', parse_status: 'completed' }],
        total: 1, page: 1, page_size: 20,
      })
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/knowledge/doc-1') {
      return send(200, {
        success: true,
        data: { id: 'doc-1', title: '售后规范', type: 'manual', parse_status: 'completed', metadata: { content: '# 售后\n正文内容' } },
      })
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/chunks/doc-1') {
      return send(200, {
        success: true,
        data: [{ id: 'chk-1', chunk_index: 0, content: '第一块', is_enabled: true, content_revision: 3 }],
        total: 1, page: 1, page_size: 25,
      })
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/knowledge-bases/kb-1/knowledge/file') {
      return send(200, { success: true, data: { id: 'doc-up', title: 'spec.pdf', parse_status: 'pending' } })
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/knowledge-bases/kb-1/knowledge/manual') {
      return send(200, { success: true, data: { id: 'doc-new', title: body.title, type: 'manual', parse_status: 'completed' } })
    }
    if (req.method === 'PUT' && url.pathname === '/api/v1/knowledge/manual/doc-1') {
      return send(200, { success: true, data: { id: 'doc-1', title: body.title, type: 'manual', parse_status: body.status === 'draft' ? 'draft' : 'completed' } })
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/knowledge-bases/kb-1/knowledge/url') {
      return send(200, { success: true, data: { id: 'doc-url', title: body.title || body.url, type: 'url', parse_status: 'pending' } })
    }
    if (req.method === 'PUT' && url.pathname === '/api/v1/knowledge/doc-1') {
      return send(200, { success: true, data: { id: 'doc-1', title: body.title, description: body.description } })
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/knowledge/doc-1/reparse') {
      return send(200, { success: true, message: 'reparsing' })
    }
    if (req.method === 'DELETE' && url.pathname === '/api/v1/knowledge/doc-1') {
      return send(200, { success: true })
    }
    if (req.method === 'PUT' && url.pathname === '/api/v1/chunks/doc-1/chk-1') {
      if (chunkStatusMode === 'conflict') return send(409, { success: false, error: { message: 'revision mismatch' } })
      if (chunkStatusMode === 'forbidden') return send(403, { success: false, error: { message: 'viewer cannot edit' } })
      return send(200, { success: true, data: { id: 'chk-1', content: body.content ?? '第一块', is_enabled: body.is_enabled ?? true, content_revision: 4 } })
    }
    if (req.method === 'DELETE' && url.pathname === '/api/v1/chunks/doc-1/chk-1') {
      return send(200, { success: true })
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/knowledge-search') {
      return send(200, { success: true, data: [{ chunk_id: 'chk-1', knowledge_id: 'doc-1', knowledge_title: '售后规范', content: '命中片段', score: 0.91 }] })
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/knowledge/search') {
      return send(200, { success: true, data: [{ id: 'doc-1', title: '售后规范', knowledge_base_id: 'kb-1' }] })
    }
    return send(404, { success: false, error: { message: `Unhandled ${req.method} ${url.pathname}` } })
  })
  t.after(() => upstream.close())

  const config = {
    authMode: 'api-key',
    baseUrl: `${upstream.baseUrl}/api/v1`,
    apiKey: 'secret-test-key',
    knowledgeBaseIds: ['kb-1'],
    maxUploadBytes: 256,
    requestTimeoutMs: 5000,
    searchTimeoutMs: 5000,
    uploadTimeoutMs: 5000,
    chatTimeoutMs: 5000,
  }
  const client = new WeknoraClient(config)
  const host = createMockPanelHost({ getConfig: () => config, getApiKeyClient: () => client })
  const srv = await host.start()
  t.after(() => srv.close())

  const mutate = (method, path, body) => fetch(`${srv.baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-DSH-Weknora-Panel': '1' },
    body: JSON.stringify(body),
  })

  // 1. List KBs (filtered by config.knowledgeBaseIds)
  let res = await fetch(`${srv.baseUrl}/weknora-panel/api/knowledge-bases`)
  assert.equal(res.status, 200)
  let json = await res.json()
  assert.equal(json.knowledgeBases.length, 1)
  assert.equal(json.knowledgeBases[0].id, 'kb-1')

  // 2. List documents
  res = await fetch(`${srv.baseUrl}/weknora-panel/api/documents?kb_id=kb-1&keyword=售后&sort_by=updated_at&sort_order=asc`)
  assert.equal(res.status, 200)
  json = await res.json()
  assert.equal(json.documents.length, 1)
  assert.equal(json.total, 1)

  // 3. Get document detail + manualContent + chunks
  res = await fetch(`${srv.baseUrl}/weknora-panel/api/document?id=doc-1&page=1&page_size=25`)
  assert.equal(res.status, 200)
  json = await res.json()
  assert.equal(json.manualContent, '# 售后\n正文内容')
  assert.equal(json.chunks[0].content_revision, 3)

  // 4. Upload valid file, reject traversal filename & oversized file
  res = await mutate('POST', '/weknora-panel/api/upload', {
    kb_id: 'kb-1',
    filename: 'spec.pdf',
    base64: Buffer.from('hello pdf').toString('base64'),
  })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).document.id, 'doc-up')

  res = await mutate('POST', '/weknora-panel/api/upload', { kb_id: 'kb-1', filename: '../bad.pdf', base64: 'YQ==' })
  assert.equal(res.status, 400)

  res = await mutate('POST', '/weknora-panel/api/upload', { kb_id: 'kb-1', filename: 'big.bin', base64: Buffer.alloc(300, 65).toString('base64') })
  assert.equal(res.status, 413)

  // 5. Create & update manual doc
  res = await mutate('POST', '/weknora-panel/api/manual', { kb_id: 'kb-1', title: '新文档', content: '# Hi', status: 'draft' })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).document.id, 'doc-new')

  res = await mutate('PUT', '/weknora-panel/api/manual/update', { knowledge_id: 'doc-1', title: '售后规范 v2', content: '# 新正文', status: 'publish' })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).document.title, '售后规范 v2')

  // 6. Import URL
  res = await mutate('POST', '/weknora-panel/api/url', { kb_id: 'kb-1', url: 'https://docs.example.com/guide', title: '指南' })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).document.id, 'doc-url')

  res = await mutate('POST', '/weknora-panel/api/url', { kb_id: 'kb-1', url: 'file:///etc/passwd' })
  assert.equal(res.status, 400)

  // 7. Update metadata, reparse, delete doc
  res = await mutate('PUT', '/weknora-panel/api/document/update', { knowledge_id: 'doc-1', title: '改标题', description: '改摘要' })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).document.description, '改摘要')

  res = await mutate('POST', '/weknora-panel/api/document/reparse', { knowledge_id: 'doc-1' })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).reparsing, true)

  res = await mutate('POST', '/weknora-panel/api/document/delete', { knowledge_id: 'doc-1' })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).deleted, true)

  // 8. Update chunk (success, 409 conflict, 403 RBAC) & delete chunk
  res = await mutate('PUT', '/weknora-panel/api/chunk/update', { knowledge_id: 'doc-1', chunk_id: 'chk-1', content: '修订内容', expected_revision: 3 })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).chunk.content_revision, 4)

  chunkStatusMode = 'conflict'
  res = await mutate('PUT', '/weknora-panel/api/chunk/update', { knowledge_id: 'doc-1', chunk_id: 'chk-1', content: '旧版本', expected_revision: 1 })
  assert.equal(res.status, 409)
  assert.match((await res.json()).error, /内容冲突/)

  chunkStatusMode = 'forbidden'
  res = await mutate('PUT', '/weknora-panel/api/chunk/update', { knowledge_id: 'doc-1', chunk_id: 'chk-1', is_enabled: false })
  assert.equal(res.status, 403)
  assert.match((await res.json()).error, /权限不足/)

  res = await mutate('POST', '/weknora-panel/api/chunk/delete', { knowledge_id: 'doc-1', chunk_id: 'chk-1' })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).deleted, true)

  // 9. Cross-KB search
  res = await mutate('POST', '/weknora-panel/api/search', { query: '售后' })
  assert.equal(res.status, 200)
  json = await res.json()
  assert.equal(json.results.length, 1)
  assert.equal(json.documents.length, 1)

  // Verify upstream received the API key on calls
  assert.ok(seen.every(call => call.apiKey === 'secret-test-key'))
})

test('panel API works in enterprise-session mode via enterpriseWeknora.authorize', async t => {
  const authSeen = []
  const upstream = await startServer((req, res) => {
    authSeen.push(req.headers.authorization)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ success: true, data: [{ id: 'kb-ent', name: '企业共享库' }] }))
  })
  t.after(() => upstream.close())

  let authorizedAgent = null
  const enterpriseWeknora = {
    async authorize(agent) {
      authorizedAgent = agent
      return {
        baseUrl: `${upstream.baseUrl}/api/v1`,
        accessToken: 'ent-short-lived-jwt',
        expiresAt: Date.now() + 60_000,
        signal: new AbortController().signal,
      }
    },
  }
  const ctx = {
    get(name) {
      return name === 'enterpriseWeknora' ? enterpriseWeknora : undefined
    },
  }
  const config = {
    authMode: 'enterprise-session',
    knowledgeBaseIds: [],
    maxUploadBytes: 50 * 1024 * 1024,
    requestTimeoutMs: 5000,
    searchTimeoutMs: 5000,
    uploadTimeoutMs: 5000,
    chatTimeoutMs: 5000,
  }
  const host = createMockPanelHost({ ctx, getConfig: () => config, getApiKeyClient: () => undefined })
  const srv = await host.start()
  t.after(() => srv.close())

  const res = await fetch(`${srv.baseUrl}/weknora-panel/api/knowledge-bases`)
  assert.equal(res.status, 200)
  const json = await res.json()
  assert.equal(json.authMode, 'enterprise-session')
  assert.equal(json.knowledgeBases[0].id, 'kb-ent')
  assert.deepEqual(authSeen, ['Bearer ent-short-lived-jwt'])
  assert.equal(authorizedAgent?.ctx, ctx)
  assert.deepEqual(authorizedAgent?.session, { panel: 'weknora' })
})

test('apply() mounts panel routes via ctx.inject(webServer) or direct ctx.webServer', () => {
  const registeredDirect = []
  const directWs = {
    protocol: 'http:',
    register(route) {
      registeredDirect.push(route.path)
      return () => {}
    },
  }
  const effects = []
  apply({
    fiber: {},
    on() {},
    tools: { register() {} },
    webServer: directWs,
    effect(fn) { effects.push(fn()) },
  }, Config({ baseUrl: 'https://kb.example', apiKey: 'k' }))

  assert.ok(registeredDirect.includes('/weknora-panel/api/knowledge-bases'))
  assert.ok(registeredDirect.includes('/weknora-panel/api/manual/update'))
  assert.ok(registeredDirect.includes('/weknora-panel/api/chunk/update'))
  for (const cleanup of effects) cleanup?.()

  const registeredInjected = []
  const injectedWs = {
    protocol: 'http:',
    register(route) {
      registeredInjected.push(route.path)
      return () => {}
    },
  }
  const injectedEffects = []
  apply({
    fiber: {},
    on() {},
    tools: { register() {} },
    inject(deps, fn) {
      assert.deepEqual(deps, ['webServer'])
      fn({ webServer: injectedWs, effect(ef) { injectedEffects.push(ef()) } })
    },
  }, Config({ baseUrl: 'https://kb.example', apiKey: 'k' }))

  assert.ok(registeredInjected.includes('/weknora-panel/api/knowledge-bases'))
  assert.ok(registeredInjected.includes('/weknora-panel/api/upload'))
  for (const cleanup of injectedEffects) cleanup?.()
})
