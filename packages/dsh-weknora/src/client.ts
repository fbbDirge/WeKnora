/** WeKnora client for JSON endpoints, multipart file uploads and SSE chat streams. */

import { enterpriseApiRoot, type ResolvedConfig } from './config.ts'
import type { EnterpriseWeknoraGrant, ToolRunContext, ToolServices } from './harness.ts'

/** One retrieval hit, as returned by WeKnora's `SearchResult`. */
export interface SearchResult {
  id?: string
  content?: string
  knowledge_id?: string
  chunk_index?: number
  knowledge_title?: string
  knowledge_filename?: string
  score?: number
  match_type?: number | string
  [key: string]: unknown
}

/** A knowledge base as listed by `GET /knowledge-bases`. */
export interface KnowledgeBaseSummary {
  id?: string
  name?: string
  description?: string
  [key: string]: unknown
}

/** One stored chunk as returned by `GET /chunks/:knowledge_id`. */
export interface ChunkRecord {
  id?: string
  content?: string
  chunk_index?: number
  knowledge_id?: string
  is_enabled?: boolean
  content_revision?: number
  index_status?: string
  chunk_type?: string
  [key: string]: unknown
}

/** A document as returned by the by-name search, `GET /knowledge-bases/:id/knowledge`, and `GET /knowledge/:id`. */
export interface DocumentRecord {
  id?: string
  title?: string
  type?: string
  file_name?: string
  file_type?: string
  file_size?: number
  parse_status?: string
  enable_status?: string
  error_message?: string
  source?: string
  description?: string
  knowledge_base_id?: string
  knowledge_base_name?: string
  metadata?: unknown
  created_at?: string
  updated_at?: string
  [key: string]: unknown
}

/** A page of documents plus its pagination envelope. */
export interface DocumentPage {
  documents: DocumentRecord[]
  total: number
  page: number
  pageSize: number
}

/** Metadata returned once WeKnora accepts a file for asynchronous parsing. */
export interface UploadedDocument extends DocumentRecord {
  id: string
  parse_status?: string
  file_size?: number
}

/** A page of chunks plus its pagination envelope. */
export interface ChunkPage {
  chunks: ChunkRecord[]
  total: number
  page: number
  pageSize: number
}

/** The assembled outcome of one streamed answer. */
export interface StreamedAnswer {
  answer: string
  references: SearchResult[]
  sessionId: string
  toolCalls: string[]
}

/** Raised for any non-2xx response or transport failure, with the key redacted. */
export class WeknoraApiError extends Error {
  readonly status: number | undefined

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'WeknoraApiError'
    this.status = status
  }
}

interface Envelope<T> {
  success?: boolean
  data?: T
  error?: unknown
  message?: string
  total?: number
  page?: number
  page_size?: number
}

/** Trim a response body for an error message without leaking a whole page. */
function snippet(body: string): string {
  const collapsed = body.replace(/\s+/g, ' ').trim()
  return collapsed.length > 300 ? `${collapsed.slice(0, 300)}…` : collapsed
}

/** Extract a human-readable reason from WeKnora's error envelope. */
function reasonOf(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } | string, message?: string }
    if (typeof parsed.error === 'string') return parsed.error
    if (typeof parsed.error?.message === 'string') return parsed.error.message
    if (typeof parsed.message === 'string') return parsed.message
  } catch {
    // Fall through to the raw snippet: a proxy may answer with HTML.
  }
  return body
}

export class WeknoraClient {
  /** A restricted credential may only request resource handles. */
  private publicModeBlocked = false
  private readonly baseUrl: string
  private readonly leaseSignal: AbortSignal | undefined
  private readonly grant: EnterpriseWeknoraGrant | undefined

  constructor(private readonly config: ResolvedConfig, grant?: EnterpriseWeknoraGrant) {
    if (config.authMode === 'enterprise-session') {
      if (!grant || typeof grant.accessToken !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(grant.accessToken)
        || !Number.isSafeInteger(grant.expiresAt) || !(grant.signal instanceof AbortSignal)) {
        throw new WeknoraApiError('A valid enterprise WeKnora authorization is required.')
      }
      // Parse failures can contain the raw URL. Report only the configuration problem.
      try {
        this.baseUrl = enterpriseApiRoot(grant.baseUrl)
      } catch {
        throw new WeknoraApiError('The enterprise Host returned an invalid WeKnora API root.')
      }
      if (config.baseUrl !== undefined && config.baseUrl !== this.baseUrl) {
        throw new WeknoraApiError('The enterprise WeKnora API root does not match the configured baseUrl.')
      }
      // Keep this call bound to the authorized audience and token even if the
      // service later updates its own account record.
      this.grant = { baseUrl: this.baseUrl, accessToken: grant.accessToken, expiresAt: grant.expiresAt, signal: grant.signal }
      this.assertActive()
      const remaining = Math.max(1, Math.min(grant.expiresAt - Date.now(), 2_147_483_647))
      this.leaseSignal = AbortSignal.any([grant.signal, AbortSignal.timeout(remaining)])
    } else {
      if (grant || !config.baseUrl) throw new WeknoraApiError('Invalid WeKnora API key configuration.')
      this.baseUrl = config.baseUrl
    }
  }

  /** A delegated client lives for exactly one tool call. */
  static async forEnterprise(config: ResolvedConfig, ctx: ToolServices, exec: ToolRunContext): Promise<WeknoraClient> {
    exec.signal.throwIfAborted()
    if (!exec.agent) throw new WeknoraApiError('Enterprise WeKnora access requires an active DSH agent.')
    const service = exec.agent.ctx?.get?.('enterpriseWeknora') ?? ctx.get?.('enterpriseWeknora')
    if (!service) throw new WeknoraApiError('The enterprise WeKnora authorization service is unavailable.')
    let grant: EnterpriseWeknoraGrant
    try {
      grant = await service.authorize(exec.agent, exec.signal)
    } catch {
      throw new WeknoraApiError('Enterprise WeKnora authorization failed. Check your enterprise session.')
    }
    return new WeknoraClient(config, grant)
  }

  /** A delegated client for one authenticated sidebar panel request in enterprise-session mode. */
  static async forEnterprisePanel(config: ResolvedConfig, ctx: ToolServices, signal: AbortSignal): Promise<WeknoraClient> {
    signal.throwIfAborted()
    const service = ctx.get?.('enterpriseWeknora')
    if (!service) throw new WeknoraApiError('企业知识库授权服务不可用，请确认已启用企业登录。', 503)
    let grant: EnterpriseWeknoraGrant
    try {
      grant = await service.authorize({ ctx, session: { panel: 'weknora' } }, signal)
    } catch (error) {
      const status = typeof (error as { status?: unknown })?.status === 'number'
        ? (error as { status: number }).status
        : 401
      const msg = error instanceof Error && error.message
        ? error.message
        : '企业知识库授权失败，请重新登录企业账号或检查知识库地址配置。'
      throw new WeknoraApiError(msg, status)
    }
    return new WeknoraClient(config, grant)
  }

  private assertActive(): void {
    if (this.grant && (this.grant.signal.aborted || this.grant.expiresAt <= Date.now())) {
      throw new WeknoraApiError('The enterprise WeKnora authorization expired or was revoked.')
    }
  }

  /** Include the grant lifetime while reading an upload as well as during the HTTP request. */
  executionSignal(signal: AbortSignal): AbortSignal {
    this.assertActive()
    return this.leaseSignal ? AbortSignal.any([signal, this.leaseSignal]) : signal
  }

  private requestSignal(callerSignal: AbortSignal, timeoutMs: number): AbortSignal {
    return AbortSignal.any([this.executionSignal(callerSignal), AbortSignal.timeout(timeoutMs)])
  }

  private headers(jsonBody = true): Record<string, string> {
    const headers: Record<string, string> = {
      'Accept': 'application/json',
    }
    if (jsonBody) headers['Content-Type'] = 'application/json'
    if (this.grant) {
      headers.Authorization = `Bearer ${this.grant.accessToken}`
    } else {
      if (this.config.apiKey !== undefined) headers['X-API-Key'] = this.config.apiKey
      if (this.config.tenantId !== undefined) headers['X-Tenant-ID'] = this.config.tenantId
    }
    return headers
  }

  private resourceMode(): 'handle' | 'public' {
    return this.config.resourceUrls === 'public' && !this.publicModeBlocked ? 'public' : 'handle'
  }

  private url(path: string, query?: Record<string, string | number | undefined>): string {
    const url = new URL(`${this.baseUrl}${path}`)
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value))
    }
    if (this.resourceMode() === 'public') url.searchParams.set('resource_urls', 'public')
    return url.toString()
  }

  private isPublicModeForbidden(error: unknown): boolean {
    return error instanceof WeknoraApiError
      && this.config.resourceUrls === 'public'
      && !this.publicModeBlocked
      && error.status === 403
      && error.message.includes('resource_urls=public')
  }

  private async fetchJson<T>(
    path: string,
    init: { method: 'GET' | 'POST' | 'PUT' | 'DELETE', body?: unknown, query?: Record<string, string | number | undefined> },
    signal: AbortSignal,
  ): Promise<Envelope<T>> {
    try {
      return await this.fetchJsonOnce(path, init, signal)
    } catch (error) {
      if (!this.isPublicModeForbidden(error)) throw error
      this.publicModeBlocked = true
      return await this.fetchJsonOnce(path, init, signal)
    }
  }

  private async fetchJsonOnce<T>(
    path: string,
    init: { method: 'GET' | 'POST' | 'PUT' | 'DELETE', body?: unknown, query?: Record<string, string | number | undefined> },
    signal: AbortSignal,
  ): Promise<Envelope<T>> {
    return this.sendForJson<T>(path, this.url(path, init.query), {
      method: init.method,
      headers: this.headers(),
      ...init.body === undefined ? {} : { body: JSON.stringify(init.body) },
    }, signal)
  }

  private async sendForJson<T>(
    path: string,
    url: string,
    init: RequestInit,
    signal: AbortSignal,
  ): Promise<Envelope<T>> {
    let response: Response
    let text: string
    try {
      response = await fetch(url, {
        ...init,
        redirect: this.grant || this.config.apiKey ? 'manual' : init.redirect ?? 'follow',
        signal: this.requestSignal(signal, this.config.requestTimeoutMs),
      })
      text = await response.text()
    } catch (cause) {
      const reason = this.redact(describeTransportFailure(cause, signal))
      throw new WeknoraApiError(`${init.method} ${path} failed: ${reason}`)
    }
    if (!response.ok) {
      const reason = snippet(this.redact(reasonOf(text)))
      throw new WeknoraApiError(`${init.method} ${path} failed with HTTP ${response.status}: ${reason}`, response.status)
    }
    try {
      return JSON.parse(text, this.grant ? (_key, value: unknown) =>
        typeof value === 'string' ? this.redact(value) : value : undefined) as Envelope<T>
    } catch {
      throw new WeknoraApiError(`${init.method} ${path} returned a non-JSON body: ${snippet(this.redact(text))}`, response.status)
    }
  }

  private redact(message: string): string {
    const secret = this.grant?.accessToken ?? this.config.apiKey
    return secret ? message.replaceAll(secret, '[redacted]') : message
  }

  /** Submit one file for indexing. Only the server decides whether this key can write to the KB. */
  async uploadFile(
    kbId: string,
    file: Blob,
    filename: string,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<UploadedDocument> {
    const path = `/knowledge-bases/${encodeURIComponent(kbId)}/knowledge/file`
    if (signal.aborted) throw new WeknoraApiError(`POST ${path} failed: the call was cancelled`)
    const body = new FormData()
    body.append('file', file, filename)
    body.append('channel', 'api')
    // Writes must not request public resource URLs or replay file bytes on a redirect.
    const envelope = await this.sendForJson<UploadedDocument>(path, `${this.baseUrl}${path}`, {
      method: 'POST', headers: this.headers(false), body, redirect: 'manual',
    }, signal)
    if (envelope?.success === false) {
      const reason = reasonOf(JSON.stringify({ message: envelope.message, error: envelope.error }))
      throw new WeknoraApiError(`POST ${path} rejected the upload: ${snippet(this.redact(reason))}`)
    }
    if (envelope?.success !== true || typeof envelope.data?.id !== 'string' || !envelope.data.id.trim()) {
      throw new WeknoraApiError(`POST ${path} returned no confirmed document ID`)
    }
    return envelope.data
  }

  /** List the knowledge bases this credential can retrieve from. */
  async listKnowledgeBases(signal: AbortSignal): Promise<KnowledgeBaseSummary[]> {
    const envelope = await this.fetchJson<KnowledgeBaseSummary[]>('/knowledge-bases', { method: 'GET' }, signal)
    return Array.isArray(envelope.data) ? envelope.data : []
  }

  /** Hybrid (vector + keyword) retrieval across one or more knowledge bases. */
  async search(
    input: { query: string, knowledgeBaseIds: string[], knowledgeIds: string[] },
    signal: AbortSignal,
  ): Promise<SearchResult[]> {
    const envelope = await this.fetchJson<SearchResult[]>('/knowledge-search', {
      method: 'POST',
      body: {
        query: input.query,
        ...input.knowledgeBaseIds.length > 0 ? { knowledge_base_ids: input.knowledgeBaseIds } : {},
        ...input.knowledgeIds.length > 0 ? { knowledge_ids: input.knowledgeIds } : {},
      },
    }, signal)
    return Array.isArray(envelope.data) ? envelope.data : []
  }

  /**
   * Find documents by title or filename. Unlike `search` this spans every
   * knowledge base the credential can see and needs no scope, so it is what
   * answers "where is the document called X".
   */
  async findDocuments(
    input: { keyword: string, limit: number },
    signal: AbortSignal,
  ): Promise<DocumentRecord[]> {
    const envelope = await this.fetchJson<DocumentRecord[]>('/knowledge/search', {
      method: 'GET',
      query: { keyword: input.keyword, limit: input.limit },
    }, signal)
    return Array.isArray(envelope.data) ? envelope.data : []
  }

  /** A document's metadata, including the generated summary WeKnora stores as `description`. */
  async getDocument(knowledgeId: string, signal: AbortSignal): Promise<DocumentRecord> {
    const envelope = await this.fetchJson<DocumentRecord>(
      `/knowledge/${encodeURIComponent(knowledgeId)}`,
      { method: 'GET' },
      signal,
    )
    return envelope.data ?? {}
  }

  /** One page of a document's stored chunks, in storage order. */
  async listChunks(
    input: { knowledgeId: string, page: number, pageSize: number },
    signal: AbortSignal,
  ): Promise<ChunkPage> {
    const envelope = await this.fetchJson<ChunkRecord[]>(`/chunks/${encodeURIComponent(input.knowledgeId)}`, {
      method: 'GET',
      query: { page: input.page, page_size: input.pageSize },
    }, signal)
    const chunks = Array.isArray(envelope.data) ? envelope.data : []
    return {
      chunks,
      total: typeof envelope.total === 'number' ? envelope.total : chunks.length,
      page: typeof envelope.page === 'number' ? envelope.page : input.page,
      pageSize: typeof envelope.page_size === 'number' ? envelope.page_size : input.pageSize,
    }
  }

  /** List paginated documents inside one knowledge base. */
  async listDocuments(
    input: {
      kbId: string
      page: number
      pageSize: number
      keyword?: string
      parseStatus?: string
      sortBy?: 'created_at' | 'updated_at' | 'file_name'
      sortOrder?: 'asc' | 'desc'
    },
    signal: AbortSignal,
  ): Promise<DocumentPage> {
    const envelope = await this.fetchJson<DocumentRecord[]>(
      `/knowledge-bases/${encodeURIComponent(input.kbId)}/knowledge`,
      {
        method: 'GET',
        query: {
          page: input.page,
          page_size: input.pageSize,
          keyword: input.keyword || undefined,
          parse_status: input.parseStatus || undefined,
          sort_by: input.sortBy || undefined,
          sort_order: input.sortOrder || undefined,
        },
      },
      signal,
    )
    const documents = Array.isArray(envelope.data) ? envelope.data : []
    return {
      documents,
      total: typeof envelope.total === 'number' ? envelope.total : documents.length,
      page: typeof envelope.page === 'number' ? envelope.page : input.page,
      pageSize: typeof envelope.page_size === 'number' ? envelope.page_size : input.pageSize,
    }
  }

  /** Create a manual Markdown document in a knowledge base. */
  async createManualDocument(
    input: { kbId: string, title: string, content: string, status: 'draft' | 'publish' },
    signal: AbortSignal,
  ): Promise<DocumentRecord> {
    const path = `/knowledge-bases/${encodeURIComponent(input.kbId)}/knowledge/manual`
    const envelope = await this.sendForJson<DocumentRecord>(path, `${this.baseUrl}${path}`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        title: input.title,
        content: input.content,
        status: input.status,
        channel: 'api',
      }),
      redirect: 'manual',
    }, signal)
    if (envelope?.success === false) {
      throw new WeknoraApiError(`POST ${path} failed: ${snippet(this.redact(reasonOf(JSON.stringify(envelope))))}`)
    }
    return envelope.data ?? {}
  }

  /** Update an existing manual Markdown document. */
  async updateManualDocument(
    input: { knowledgeId: string, title: string, content: string, status: 'draft' | 'publish' },
    signal: AbortSignal,
  ): Promise<DocumentRecord> {
    const path = `/knowledge/manual/${encodeURIComponent(input.knowledgeId)}`
    const envelope = await this.sendForJson<DocumentRecord>(path, `${this.baseUrl}${path}`, {
      method: 'PUT',
      headers: this.headers(),
      body: JSON.stringify({
        title: input.title,
        content: input.content,
        status: input.status,
        channel: 'api',
      }),
      redirect: 'manual',
    }, signal)
    if (envelope?.success === false) {
      throw new WeknoraApiError(`PUT ${path} failed: ${snippet(this.redact(reasonOf(JSON.stringify(envelope))))}`)
    }
    return envelope.data ?? {}
  }

  /** Create a knowledge document by fetching a remote URL. */
  async createFromUrl(
    input: { kbId: string, url: string, title?: string },
    signal: AbortSignal,
  ): Promise<DocumentRecord> {
    const path = `/knowledge-bases/${encodeURIComponent(input.kbId)}/knowledge/url`
    const envelope = await this.sendForJson<DocumentRecord>(path, `${this.baseUrl}${path}`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        url: input.url,
        ...(input.title ? { title: input.title } : {}),
        channel: 'api',
      }),
      redirect: 'manual',
    }, signal)
    if (envelope?.success === false) {
      throw new WeknoraApiError(`POST ${path} failed: ${snippet(this.redact(reasonOf(JSON.stringify(envelope))))}`)
    }
    return envelope.data ?? {}
  }

  /** Update a document's title and/or summary description. */
  async updateDocument(
    input: { knowledgeId: string, title?: string, description?: string },
    signal: AbortSignal,
  ): Promise<DocumentRecord> {
    const path = `/knowledge/${encodeURIComponent(input.knowledgeId)}`
    const body: Record<string, unknown> = {}
    if (input.title !== undefined) body.title = input.title
    if (input.description !== undefined) body.description = input.description
    const envelope = await this.sendForJson<DocumentRecord>(path, `${this.baseUrl}${path}`, {
      method: 'PUT',
      headers: this.headers(),
      body: JSON.stringify(body),
      redirect: 'manual',
    }, signal)
    if (envelope?.success === false) {
      throw new WeknoraApiError(`PUT ${path} failed: ${snippet(this.redact(reasonOf(JSON.stringify(envelope))))}`)
    }
    return envelope.data ?? {}
  }

  /** Trigger re-parsing of a knowledge document. */
  async reparseDocument(knowledgeId: string, signal: AbortSignal): Promise<void> {
    const path = `/knowledge/${encodeURIComponent(knowledgeId)}/reparse`
    const envelope = await this.sendForJson<unknown>(path, `${this.baseUrl}${path}`, {
      method: 'POST',
      headers: this.headers(),
      body: '{}',
      redirect: 'manual',
    }, signal)
    if (envelope?.success === false) {
      throw new WeknoraApiError(`POST ${path} failed: ${snippet(this.redact(reasonOf(JSON.stringify(envelope))))}`)
    }
  }

  /** Delete a knowledge document. */
  async deleteDocument(knowledgeId: string, signal: AbortSignal): Promise<void> {
    const path = `/knowledge/${encodeURIComponent(knowledgeId)}`
    const envelope = await this.sendForJson<unknown>(path, `${this.baseUrl}${path}`, {
      method: 'DELETE',
      headers: this.headers(),
      redirect: 'manual',
    }, signal)
    if (envelope?.success === false) {
      throw new WeknoraApiError(`DELETE ${path} failed: ${snippet(this.redact(reasonOf(JSON.stringify(envelope))))}`)
    }
  }

  /** Edit a single chunk's text or enabled status with optimistic revision check. */
  async updateChunk(
    input: { knowledgeId: string, chunkId: string, content?: string, isEnabled?: boolean, expectedRevision?: number },
    signal: AbortSignal,
  ): Promise<ChunkRecord> {
    const path = `/chunks/${encodeURIComponent(input.knowledgeId)}/${encodeURIComponent(input.chunkId)}`
    const body: Record<string, unknown> = {}
    if (input.content !== undefined) body.content = input.content
    if (input.isEnabled !== undefined) body.is_enabled = input.isEnabled
    if (input.expectedRevision !== undefined) body.expected_revision = input.expectedRevision
    const envelope = await this.sendForJson<ChunkRecord>(path, `${this.baseUrl}${path}`, {
      method: 'PUT',
      headers: this.headers(),
      body: JSON.stringify(body),
      redirect: 'manual',
    }, signal)
    if (envelope?.success === false) {
      throw new WeknoraApiError(`PUT ${path} failed: ${snippet(this.redact(reasonOf(JSON.stringify(envelope))))}`)
    }
    return envelope.data ?? {}
  }

  /** Delete one chunk from a knowledge document. */
  async deleteChunk(input: { knowledgeId: string, chunkId: string }, signal: AbortSignal): Promise<void> {
    const path = `/chunks/${encodeURIComponent(input.knowledgeId)}/${encodeURIComponent(input.chunkId)}`
    const envelope = await this.sendForJson<unknown>(path, `${this.baseUrl}${path}`, {
      method: 'DELETE',
      headers: this.headers(),
      redirect: 'manual',
    }, signal)
    if (envelope?.success === false) {
      throw new WeknoraApiError(`DELETE ${path} failed: ${snippet(this.redact(reasonOf(JSON.stringify(envelope))))}`)
    }
  }

  /** Create a conversation container to hold one or more asked questions. */
  async createSession(title: string, signal: AbortSignal): Promise<string> {
    const envelope = await this.fetchJson<{ id?: string }>('/sessions', {
      method: 'POST',
      body: { title },
    }, signal)
    const id = envelope.data?.id
    if (typeof id !== 'string' || id === '') {
      throw new WeknoraApiError('POST /sessions returned no session id')
    }
    return id
  }

  /**
   * Ask a question and assemble the streamed answer. `agentId` selects the
   * ReAct pipeline (`/agent-chat`); without it the RAG pipeline answers
   * (`/knowledge-chat`).
   */
  async ask(
    input: {
      sessionId: string
      query: string
      knowledgeBaseIds: string[]
      agentId: string | undefined
      webSearch: boolean
    },
    signal: AbortSignal,
  ): Promise<StreamedAnswer> {
    const route = input.agentId === undefined ? 'knowledge-chat' : 'agent-chat'
    const path = `/${route}/${encodeURIComponent(input.sessionId)}`
    const body = {
      query: input.query,
      channel: 'api',
      ...input.knowledgeBaseIds.length > 0 ? { knowledge_base_ids: input.knowledgeBaseIds } : {},
      ...input.agentId === undefined ? {} : { agent_id: input.agentId, agent_enabled: true },
      ...input.webSearch ? { web_search_enabled: true } : {},
    }
    const open = async (): Promise<Response> => {
      const combined = this.requestSignal(signal, this.config.chatTimeoutMs)
      try {
        return await fetch(this.url(path), {
          method: 'POST',
          headers: { ...this.headers(), Accept: 'text/event-stream' },
          redirect: this.grant || this.config.apiKey ? 'manual' : 'follow',
          body: JSON.stringify(body),
          signal: combined,
        })
      } catch (cause) {
        throw new WeknoraApiError(`POST ${path} failed: ${this.redact(describeTransportFailure(cause, signal))}`)
      }
    }
    const responseError = async (response: Response): Promise<WeknoraApiError> => {
      let reason: string
      try {
        reason = reasonOf(await response.text())
      } catch (cause) {
        reason = describeTransportFailure(cause, signal)
      }
      return new WeknoraApiError(`POST ${path} failed with HTTP ${response.status}: ${snippet(this.redact(reason))}`, response.status)
    }
    let response = await open()
    if (!response.ok) {
      const error = await responseError(response)
      if (!this.isPublicModeForbidden(error)) throw error
      this.publicModeBlocked = true
      response = await open()
      if (!response.ok) throw await responseError(response)
    }
    if (response.body === null) {
      throw new WeknoraApiError(`POST ${path} returned no response body`)
    }
    return await assembleStream(response.body, input.sessionId, path, signal, message => this.redact(message))
  }
}

/** Turn an aborted or refused fetch into a message that names the real cause. */
function describeTransportFailure(cause: unknown, callerSignal: AbortSignal): string {
  if (cause instanceof Error && cause.name === 'AbortError') {
    return callerSignal.aborted ? 'the call was cancelled' : 'the request timed out'
  }
  if (cause instanceof Error && cause.name === 'TimeoutError') return 'the request timed out'
  return cause instanceof Error ? cause.message : String(cause)
}

/** One decoded `data:` payload of the WeKnora stream. */
interface StreamEvent {
  response_type?: string
  content?: string
  knowledge_references?: SearchResult[]
  session_id?: string
  tool_calls?: { function?: { name?: string }, name?: string }[]
}

/**
 * Consume WeKnora's `text/event-stream` and assemble the parts a tool result
 * needs: the answer text, its citations, and the tool names the agent used.
 * Server-side `error` events become a thrown failure so the model is never
 * handed a silently empty answer.
 */
async function assembleStream(
  body: ReadableStream<Uint8Array>,
  sessionId: string,
  path: string,
  callerSignal: AbortSignal,
  redact: (value: string) => string,
): Promise<StreamedAnswer> {
  const decoder = new TextDecoder()
  const reader = body.getReader()
  const answer: string[] = []
  const toolCalls: string[] = []
  let references: SearchResult[] = []
  let resolvedSessionId = sessionId
  let buffer = ''
  let completed = false

  const consumeLine = (line: string): void => {
    if (!line.startsWith('data:')) return
    const payload = line.slice(5).trim()
    if (payload === '' || payload === '[DONE]') return
    let event: StreamEvent
    try {
      event = JSON.parse(payload, (key, value: unknown) =>
        key !== 'response_type' && typeof value === 'string' ? redact(value) : value) as StreamEvent
    } catch {
      return
    }
    if (typeof event.session_id === 'string' && event.session_id !== '') resolvedSessionId = event.session_id
    switch (event.response_type) {
      case 'answer':
        if (typeof event.content === 'string') answer.push(event.content)
        break
      case 'references':
        if (Array.isArray(event.knowledge_references)) references = event.knowledge_references
        break
      case 'tool_call':
        for (const call of event.tool_calls ?? []) {
          const name = call.function?.name ?? call.name
          if (typeof name === 'string' && name !== '' && !toolCalls.includes(name)) toolCalls.push(name)
        }
        break
      case 'error':
        throw new WeknoraApiError(`POST ${path} streamed an error: ${event.content ?? 'unknown error'}`)
      case 'complete':
        completed = true
        break
      default:
        break
    }
  }

  try {
    while (!completed) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        consumeLine(buffer.slice(0, newline).replace(/\r$/, ''))
        buffer = buffer.slice(newline + 1)
        if (completed) break
        newline = buffer.indexOf('\n')
      }
    }
    if (!completed && buffer !== '') consumeLine(buffer.replace(/\r$/, ''))
  } catch (cause) {
    if (cause instanceof WeknoraApiError) throw cause
    throw new WeknoraApiError(`POST ${path} stream failed: ${redact(describeTransportFailure(cause, callerSignal))}`)
  } finally {
    await reader.cancel().catch(() => undefined)
  }

  // WeKnora ends every answer with a `complete` event. Without it the stream was
  // cut short, and handing the model the partial text would present a truncated
  // answer as a whole one.
  if (!completed) {
    throw new WeknoraApiError(`POST ${path} ended before WeKnora completed the answer; `
      + `${answer.join('').length} character(s) had streamed`)
  }

  return { answer: redact(answer.join('')), references, sessionId: resolvedSessionId, toolCalls }
}
