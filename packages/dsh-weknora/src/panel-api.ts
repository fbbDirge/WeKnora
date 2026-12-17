/** Authenticated Host HTTP bridge powering the WeKnora sidebar workbench panel. */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { WeknoraApiError, WeknoraClient } from './client.ts'
import type { ResolvedConfig } from './config.ts'
import type { HarnessContext, WebServerPeer, WebServerService } from './harness.ts'

const MAX_JSON_BYTES = 2 * 1024 * 1024
const SAFE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/

class PanelError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  })
  res.end(JSON.stringify(body))
}

function requireOwner(peer: WebServerPeer | undefined): void {
  if (!peer) throw new PanelError(401, '请先登录 DSH。')
  if (peer.principal?.kind !== 'owner') throw new PanelError(403, '仅当前工作区拥有者可使用知识库管理面板。')
}

function checkMutationRequest(req: IncomingMessage, webServer: WebServerService): void {
  if (req.headers['x-dsh-weknora-panel'] !== '1'
    || req.headers['sec-fetch-site'] === 'cross-site'
    || !/^application\/json(?:;|$)/i.test(String(req.headers['content-type'] ?? ''))
    || (req.headers.origin && req.headers.origin !== `${webServer.protocol ?? 'http:'}//${req.headers.host}`)) {
    throw new PanelError(403, '请从当前 DSH 的知识库管理面板发起操作。')
  }
}

async function readJsonBody(req: IncomingMessage, maxBytes = MAX_JSON_BYTES): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
    bytes += buf.byteLength
    if (bytes > maxBytes) throw new PanelError(413, '请求内容超过大小限制。')
    chunks.push(buf)
  }
  if (bytes === 0) return {}
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new PanelError(400, '请求体必须为 JSON 对象。')
    }
    return parsed as Record<string, unknown>
  } catch (error) {
    if (error instanceof PanelError) throw error
    throw new PanelError(400, '请求 JSON 格式无效。')
  }
}

function requireId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !SAFE_ID_RE.test(value.trim())) {
    throw new PanelError(400, `${label}无效。`)
  }
  return value.trim()
}

function parsePositiveInt(value: string | null, fallback: number, max: number): number {
  if (!value) return fallback
  const n = Number(value)
  if (!Number.isFinite(n) || n < 1) return fallback
  return Math.min(Math.floor(n), max)
}

function extractManualContent(metadata: unknown): string | undefined {
  let obj: unknown = metadata
  if (typeof obj === 'string' && obj.trim()) {
    try { obj = JSON.parse(obj) } catch { return undefined }
  }
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    const content = (obj as Record<string, unknown>).content
    if (typeof content === 'string') return content
  }
  return undefined
}

function safeFilename(raw: unknown): string {
  if (typeof raw !== 'string') throw new PanelError(400, '请提供有效的文件名。')
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 255 || /[/\\\u0000-\u001f\u007f]/u.test(trimmed) || trimmed === '.' || trimmed === '..') {
    throw new PanelError(400, '文件名包含非法字符。')
  }
  return trimmed
}

function mapError(error: unknown): { status: number; message: string } {
  if (error instanceof PanelError) return { status: error.status, message: error.message }
  if (error instanceof WeknoraApiError) {
    const status = error.status && error.status >= 400 && error.status < 600 ? error.status : 502
    if (status === 403) return { status: 403, message: `权限不足：${error.message}` }
    if (status === 409) return { status: 409, message: `内容冲突（可能已被他人修改），请刷新后重试：${error.message}` }
    return { status, message: error.message }
  }
  return { status: 502, message: error instanceof Error ? error.message : '请求 WeKnora 知识库失败。' }
}

export interface PanelApiDeps {
  getConfig: () => ResolvedConfig
  getApiKeyClient: () => WeknoraClient | undefined
}

/** Register authenticated `/weknora-panel/api/*` endpoints on `ctx.webServer`. */
export function registerWeKnoraPanelApi(ctx: HarnessContext, webServer: WebServerService, deps: PanelApiDeps): () => void {
  const lifecycle = new AbortController()

  async function resolveClient(signal: AbortSignal): Promise<{ client: WeknoraClient; config: ResolvedConfig; signal: AbortSignal }> {
    const config = deps.getConfig()
    if (config.authMode === 'enterprise-session') {
      const client = await WeknoraClient.forEnterprisePanel(config, ctx, signal)
      return { client, config, signal: client.executionSignal(signal) }
    }
    const client = deps.getApiKeyClient()
    if (!client) {
      throw new PanelError(503, 'WeKnora 尚未配置服务地址或 API Key，请先在「设置 → WeKnora 知识库」完成配置。')
    }
    return { client, config, signal }
  }

  function wrap(
    method: 'GET' | 'POST' | 'PUT',
    fn: (req: IncomingMessage, res: ServerResponse, url: URL, signal: AbortSignal) => Promise<void>,
  ) {
    return async (req: IncomingMessage, res: ServerResponse, peer?: WebServerPeer): Promise<void> => {
      const closed = new AbortController()
      const onClose = () => closed.abort()
      res.once('close', onClose)
      try {
        requireOwner(peer)
        if (req.method !== method) throw new PanelError(405, `此接口仅支持 ${method} 请求。`)
        if (method !== 'GET') checkMutationRequest(req, webServer)
        const signal = AbortSignal.any([closed.signal, lifecycle.signal])
        const url = new URL(req.url ?? '/', 'http://dsh.invalid')
        await fn(req, res, url, signal)
      } catch (error) {
        const { status, message } = mapError(error)
        sendJson(res, status, { error: message })
      } finally {
        res.off('close', onClose)
      }
    }
  }

  const routes = [
    webServer.register({
      kind: 'exact',
      path: '/weknora-panel/api/knowledge-bases',
      handler: wrap('GET', async (_req, res, _url, rawSignal) => {
        const { client, config, signal } = await resolveClient(rawSignal)
        const all = await client.listKnowledgeBases(signal)
        const allowed = config.knowledgeBaseIds.length > 0
          ? all.filter(kb => typeof kb.id === 'string' && config.knowledgeBaseIds.includes(kb.id))
          : all
        sendJson(res, 200, {
          authMode: config.authMode,
          maxUploadBytes: config.maxUploadBytes,
          knowledgeBases: allowed,
        })
      }),
    }),

    webServer.register({
      kind: 'exact',
      path: '/weknora-panel/api/documents',
      handler: wrap('GET', async (_req, res, url, rawSignal) => {
        const kbId = requireId(url.searchParams.get('kb_id'), '知识库 ID')
        const page = parsePositiveInt(url.searchParams.get('page'), 1, 500)
        const pageSize = parsePositiveInt(url.searchParams.get('page_size'), 20, 100)
        const keyword = url.searchParams.get('keyword')?.trim() || undefined
        const parseStatus = url.searchParams.get('parse_status')?.trim() || undefined
        const rawSortBy = url.searchParams.get('sort_by')
        const sortBy = rawSortBy === 'updated_at' || rawSortBy === 'file_name' ? rawSortBy : 'created_at'
        const sortOrder = url.searchParams.get('sort_order') === 'asc' ? 'asc' : 'desc'

        const { client, signal } = await resolveClient(rawSignal)
        const result = await client.listDocuments({
          kbId,
          page,
          pageSize,
          sortBy,
          sortOrder,
          ...(keyword !== undefined ? { keyword } : {}),
          ...(parseStatus !== undefined ? { parseStatus } : {}),
        }, signal)
        sendJson(res, 200, result)
      }),
    }),

    webServer.register({
      kind: 'exact',
      path: '/weknora-panel/api/document',
      handler: wrap('GET', async (_req, res, url, rawSignal) => {
        const knowledgeId = requireId(url.searchParams.get('id'), '文档 ID')
        const page = parsePositiveInt(url.searchParams.get('page'), 1, 500)
        const pageSize = parsePositiveInt(url.searchParams.get('page_size'), 25, 100)

        const { client, signal } = await resolveClient(rawSignal)
        const [document, chunkPage] = await Promise.all([
          client.getDocument(knowledgeId, signal),
          client.listChunks({ knowledgeId, page, pageSize }, signal).catch(() => ({ chunks: [], total: 0, page, pageSize })),
        ])
        const manualContent = extractManualContent(document.metadata)
        sendJson(res, 200, {
          document,
          manualContent: manualContent ?? null,
          chunks: chunkPage.chunks,
          totalChunks: chunkPage.total,
          page: chunkPage.page,
          pageSize: chunkPage.pageSize,
        })
      }),
    }),

    webServer.register({
      kind: 'exact',
      path: '/weknora-panel/api/upload',
      handler: wrap('POST', async (req, res, _url, rawSignal) => {
        const { client, config, signal } = await resolveClient(rawSignal)
        const maxJson = Math.ceil(config.maxUploadBytes / 3) * 4 + 64 * 1024
        const body = await readJsonBody(req, maxJson)
        const kbId = requireId(body.kb_id, '目标知识库 ID')
        const filename = safeFilename(body.filename)
        if (typeof body.base64 !== 'string' || !body.base64.length) {
          throw new PanelError(400, '上传文件内容不能为空。')
        }
        const bytes = Buffer.from(body.base64, 'base64')
        if (!bytes.length || bytes.length > config.maxUploadBytes) {
          throw new PanelError(413, `文件大小不能超过 ${Math.round(config.maxUploadBytes / (1024 * 1024))} MiB。`)
        }
        const uploaded = await client.uploadFile(kbId, new Blob([bytes]), filename, signal)
        sendJson(res, 200, { uploaded: true, document: uploaded })
      }),
    }),

    webServer.register({
      kind: 'exact',
      path: '/weknora-panel/api/manual',
      handler: wrap('POST', async (req, res, _url, rawSignal) => {
        const body = await readJsonBody(req)
        const kbId = requireId(body.kb_id, '目标知识库 ID')
        const title = typeof body.title === 'string' ? body.title.trim() : ''
        const content = typeof body.content === 'string' ? body.content : ''
        if (!title) throw new PanelError(400, '请填写文档标题。')
        if (!content.trim()) throw new PanelError(400, '请填写文档正文内容。')
        const status = body.status === 'draft' ? 'draft' : 'publish'
        const { client, signal } = await resolveClient(rawSignal)
        const document = await client.createManualDocument({ kbId, title, content, status }, signal)
        sendJson(res, 200, { created: true, document })
      }),
    }),

    webServer.register({
      kind: 'exact',
      path: '/weknora-panel/api/manual/update',
      handler: wrap('PUT', async (req, res, _url, rawSignal) => {
        const body = await readJsonBody(req)
        const knowledgeId = requireId(body.knowledge_id, '文档 ID')
        const title = typeof body.title === 'string' ? body.title.trim() : ''
        const content = typeof body.content === 'string' ? body.content : ''
        if (!title) throw new PanelError(400, '请填写文档标题。')
        if (!content.trim()) throw new PanelError(400, '请填写文档正文内容。')
        const status = body.status === 'draft' ? 'draft' : 'publish'
        const { client, signal } = await resolveClient(rawSignal)
        const document = await client.updateManualDocument({ knowledgeId, title, content, status }, signal)
        sendJson(res, 200, { updated: true, document })
      }),
    }),

    webServer.register({
      kind: 'exact',
      path: '/weknora-panel/api/url',
      handler: wrap('POST', async (req, res, _url, rawSignal) => {
        const body = await readJsonBody(req)
        const kbId = requireId(body.kb_id, '目标知识库 ID')
        const rawUrl = typeof body.url === 'string' ? body.url.trim() : ''
        if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
          throw new PanelError(400, '请输入有效的 http:// 或 https:// 网址。')
        }
        const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : undefined
        const { client, signal } = await resolveClient(rawSignal)
        const document = await client.createFromUrl({
          kbId,
          url: rawUrl,
          ...(title !== undefined ? { title } : {}),
        }, signal)
        sendJson(res, 200, { created: true, document })
      }),
    }),

    webServer.register({
      kind: 'exact',
      path: '/weknora-panel/api/document/update',
      handler: wrap('PUT', async (req, res, _url, rawSignal) => {
        const body = await readJsonBody(req)
        const knowledgeId = requireId(body.knowledge_id, '文档 ID')
        const title = typeof body.title === 'string' ? body.title.trim() : undefined
        const description = typeof body.description === 'string' ? body.description : undefined
        if (title !== undefined && !title) throw new PanelError(400, '文档标题不能为空。')
        if (title === undefined && description === undefined) throw new PanelError(400, '请提供需要修改的标题或摘要。')
        const { client, signal } = await resolveClient(rawSignal)
        const document = await client.updateDocument({
          knowledgeId,
          ...(title !== undefined ? { title } : {}),
          ...(description !== undefined ? { description } : {}),
        }, signal)
        sendJson(res, 200, { updated: true, document })
      }),
    }),

    webServer.register({
      kind: 'exact',
      path: '/weknora-panel/api/document/reparse',
      handler: wrap('POST', async (req, res, _url, rawSignal) => {
        const body = await readJsonBody(req)
        const knowledgeId = requireId(body.knowledge_id, '文档 ID')
        const { client, signal } = await resolveClient(rawSignal)
        await client.reparseDocument(knowledgeId, signal)
        sendJson(res, 200, { reparsing: true, knowledge_id: knowledgeId })
      }),
    }),

    webServer.register({
      kind: 'exact',
      path: '/weknora-panel/api/document/delete',
      handler: wrap('POST', async (req, res, _url, rawSignal) => {
        const body = await readJsonBody(req)
        const knowledgeId = requireId(body.knowledge_id, '文档 ID')
        const { client, signal } = await resolveClient(rawSignal)
        await client.deleteDocument(knowledgeId, signal)
        sendJson(res, 200, { deleted: true, knowledge_id: knowledgeId })
      }),
    }),

    webServer.register({
      kind: 'exact',
      path: '/weknora-panel/api/chunk/update',
      handler: wrap('PUT', async (req, res, _url, rawSignal) => {
        const body = await readJsonBody(req)
        const knowledgeId = requireId(body.knowledge_id, '文档 ID')
        const chunkId = requireId(body.chunk_id, '分块 ID')
        const content = typeof body.content === 'string' ? body.content : undefined
        const isEnabled = typeof body.is_enabled === 'boolean' ? body.is_enabled : undefined
        const expectedRevision = typeof body.expected_revision === 'number' && Number.isInteger(body.expected_revision) && body.expected_revision >= 0
          ? body.expected_revision
          : undefined
        if (content === undefined && isEnabled === undefined) {
          throw new PanelError(400, '请提供需要更新的分块正文或启用状态。')
        }
        const { client, signal } = await resolveClient(rawSignal)
        const chunk = await client.updateChunk({
          knowledgeId,
          chunkId,
          ...(content !== undefined ? { content } : {}),
          ...(isEnabled !== undefined ? { isEnabled } : {}),
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        }, signal)
        sendJson(res, 200, { updated: true, chunk })
      }),
    }),

    webServer.register({
      kind: 'exact',
      path: '/weknora-panel/api/chunk/delete',
      handler: wrap('POST', async (req, res, _url, rawSignal) => {
        const body = await readJsonBody(req)
        const knowledgeId = requireId(body.knowledge_id, '文档 ID')
        const chunkId = requireId(body.chunk_id, '分块 ID')
        const { client, signal } = await resolveClient(rawSignal)
        await client.deleteChunk({ knowledgeId, chunkId }, signal)
        sendJson(res, 200, { deleted: true, chunk_id: chunkId })
      }),
    }),

    webServer.register({
      kind: 'exact',
      path: '/weknora-panel/api/search',
      handler: wrap('POST', async (req, res, _url, rawSignal) => {
        const body = await readJsonBody(req)
        const query = typeof body.query === 'string' ? body.query.trim() : ''
        if (!query) throw new PanelError(400, '请输入检索关键词。')
        const rawKbIds = Array.isArray(body.knowledge_base_ids)
          ? body.knowledge_base_ids.filter((id): id is string => typeof id === 'string' && SAFE_ID_RE.test(id))
          : []
        const { client, config, signal } = await resolveClient(rawSignal)
        let knowledgeBaseIds = rawKbIds
        if (knowledgeBaseIds.length === 0) {
          const all = await client.listKnowledgeBases(signal)
          const visible = all.flatMap(kb => typeof kb.id === 'string' && kb.id ? [kb.id] : [])
          knowledgeBaseIds = config.knowledgeBaseIds.length > 0
            ? visible.filter(id => config.knowledgeBaseIds.includes(id))
            : visible
        }
        const [results, documents] = await Promise.all([
          knowledgeBaseIds.length > 0
            ? client.search({ query, knowledgeBaseIds, knowledgeIds: [] }, signal)
            : Promise.resolve([]),
          client.findDocuments({ keyword: query, limit: 15 }, signal).catch(() => []),
        ])
        sendJson(res, 200, { query, results: results.slice(0, 20), documents })
      }),
    }),
  ]

  return () => {
    lifecycle.abort()
    for (const off of routes) off()
  }
}
