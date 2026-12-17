/** Plugin configuration: shape, defaults, and load-time validation. */

/** Which tools the plugin registers. Omitted entries keep their default. */
export interface ToolToggles {
  listKnowledgeBases?: boolean
  search?: boolean
  readDocument?: boolean
  upload?: boolean
  ask?: boolean
}

export type AuthMode = 'api-key' | 'enterprise-session'

/** User-supplied configuration, as written in a Cordis patch row. */
export interface Config {
  /** Use the current DSH enterprise identity for each tool execution, or a deployment API key. */
  authMode?: AuthMode
  /** Optional Settings override for this profile's WeKnora API root. */
  endpoint?: string
  /** Write-only JSON pair [destination, API key]. An empty string clears the credential. */
  credential?: string
  /** WeKnora API root, with or without the `/api/v1` suffix. */
  baseUrl?: string
  /** Tenant or platform API key, sent as `X-API-Key`. */
  apiKey?: string
  /** Workspace id, required only for platform-scoped API keys (`X-Tenant-ID`). */
  tenantId?: string
  /** Default retrieval scope. A single id is also the default upload destination. */
  knowledgeBaseIds?: string[]
  /** Default custom agent for `weknora_ask`; omitted uses the RAG pipeline. */
  agentId?: string
  /** Default and maximum number of chunks a search returns. */
  maxResults?: number
  /** Maximum number of bytes accepted from a workspace file or chat attachment for upload. */
  maxUploadBytes?: number
  /** Per-chunk character budget before the plugin truncates content. */
  maxChunkChars?: number
  /** Timeout for non-streaming requests. */
  requestTimeoutMs?: number
  /** Timeout for a streamed answer, which includes model and tool time. */
  chatTimeoutMs?: number
  /**
   * `public` asks WeKnora for directly loadable file URLs in answers and
   * citations (the default: dsh can render `https://` Markdown images, not
   * `resource://` handles). `handle` keeps the internal references.
   */
  resourceUrls?: 'handle' | 'public'
  /** Tool-name prefix, so two instances can serve two deployments. */
  toolPrefix?: string
  /** Per-tool registration switches. */
  tools?: ToolToggles
}

/** Configuration after defaults and validation. */
export interface ResolvedConfig {
  authMode: AuthMode
  /** Undefined only when the enterprise deployment leaves the API root to the Host. */
  baseUrl: string | undefined
  apiKey: string | undefined
  tenantId: string | undefined
  knowledgeBaseIds: string[]
  agentId: string | undefined
  maxResults: number
  maxChunkChars: number
  maxUploadBytes: number
  requestTimeoutMs: number
  chatTimeoutMs: number
  resourceUrls: 'handle' | 'public'
  toolPrefix: string
  tools: Required<ToolToggles>
}

const DEFAULTS = {
  baseUrl: 'http://localhost:8080/api/v1',
  maxResults: 8,
  maxChunkChars: 1200,
  maxUploadBytes: 50 * 1024 * 1024,
  requestTimeoutMs: 30_000,
  chatTimeoutMs: 300_000,
  resourceUrls: 'public',
  toolPrefix: 'weknora',
} as const

/** Thrown when a patch row configures this plugin in a way it cannot serve. */
export class ConfigError extends Error {
  constructor(violations: string[]) {
    super(`dsh-weknora configuration is invalid:\n  - ${violations.join('\n  - ')}`)
    this.name = 'ConfigError'
  }
}

const API_ROOT = /\/api\/v\d+$/
const TOOL_PREFIX = /^[a-z][a-z0-9_]*$/

/**
 * Normalize a WeKnora base URL to an API root. Both `https://kb.example.com`
 * and `https://kb.example.com/api/v1` are accepted, because a deployment's
 * documented address is usually the bare origin.
 */
export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  return API_ROOT.test(trimmed) ? trimmed : `${trimmed}/api/v1`
}

/**
 * A delegated credential is valid only at the trusted, complete WeKnora API root.
 * HTTP is supported for local development on loopback.
 */
export function enterpriseApiRoot(value: string): string {
  const url = new URL(value)
  const loopback = ['localhost', '[::1]'].includes(url.hostname) || /^127(?:\.\d{1,3}){3}$/.test(url.hostname)
  const path = url.pathname.replace(/\/+$/, '')
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
    || url.username || url.password || /[?#]/.test(value) || !API_ROOT.test(path)) {
    throw new Error('The enterprise WeKnora API root is invalid.')
  }
  return url.origin + path
}

function positiveInt(value: unknown, field: string, violations: string[]): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    violations.push(`${field} must be a positive number, received ${JSON.stringify(value)}`)
    return undefined
  }
  return Math.floor(value)
}

function stringList(value: unknown, field: string, violations: string[]): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some(entry => typeof entry !== 'string' || entry.trim() === '')) {
    violations.push(`${field} must be an array of non-empty strings`)
    return undefined
  }
  return (value as string[]).map(entry => entry.trim())
}

function optionalString(value: unknown, field: string, violations: string[]): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') {
    violations.push(`${field} must be a string`)
    return undefined
  }
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function toggle(value: unknown, field: string, fallback: boolean, violations: string[]): boolean {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') {
    violations.push(`${field} must be a boolean`)
    return fallback
  }
  return value
}

/**
 * Apply defaults and reject an unusable row while the plugin loads, so a typo
 * surfaces at boot rather than inside the first tool call the model makes.
 * @param raw - the `config` value from the Cordis row.
 * @returns configuration every consumer can read without re-checking.
 */
export function resolveConfig(raw: Config | undefined): ResolvedConfig {
  const violations: string[] = []
  const config = raw ?? {}
  if (typeof config !== 'object' || Array.isArray(config)) {
    throw new ConfigError(['config must be an object'])
  }

  const authMode = config.authMode === undefined ? 'api-key' : config.authMode
  if (authMode !== 'api-key' && authMode !== 'enterprise-session') {
    violations.push('authMode must be "api-key" or "enterprise-session"')
  }
  const baseUrlInput = optionalString(config.baseUrl, 'baseUrl', violations)
    ?? (authMode === 'api-key' ? DEFAULTS.baseUrl : undefined)
  let baseUrl: string | undefined
  if (baseUrlInput !== undefined) {
    try {
      const url = new URL(normalizeBaseUrl(baseUrlInput))
      if (authMode === 'enterprise-session') {
        baseUrl = enterpriseApiRoot(url.toString())
      } else {
        if (url.protocol !== 'http:' && url.protocol !== 'https:') violations.push('baseUrl must use http or https')
        baseUrl = url.toString().replace(/\/+$/, '')
      }
    } catch {
      violations.push('baseUrl must be an absolute URL acceptable for the selected authMode')
    }
  }

  const resourceUrls = config.resourceUrls ?? DEFAULTS.resourceUrls
  if (resourceUrls !== 'handle' && resourceUrls !== 'public') {
    violations.push(`resourceUrls must be "handle" or "public", received ${JSON.stringify(resourceUrls)}`)
  }

  const toolPrefix = optionalString(config.toolPrefix, 'toolPrefix', violations) ?? DEFAULTS.toolPrefix
  if (!TOOL_PREFIX.test(toolPrefix)) {
    violations.push(`toolPrefix must match ${String(TOOL_PREFIX)}, received ${JSON.stringify(toolPrefix)}`)
  }

  const toolToggles = config.tools ?? {}
  if (typeof toolToggles !== 'object' || Array.isArray(toolToggles)) {
    violations.push('tools must be an object of booleans')
  }

  const maxUploadBytes = config.maxUploadBytes === undefined ? DEFAULTS.maxUploadBytes : config.maxUploadBytes
  if (!Number.isSafeInteger(maxUploadBytes) || maxUploadBytes < 1) violations.push('maxUploadBytes must be a positive integer')

  const resolved: ResolvedConfig = {
    authMode,
    baseUrl,
    apiKey: authMode === 'enterprise-session' ? undefined : optionalString(config.apiKey, 'apiKey', violations),
    tenantId: authMode === 'enterprise-session' ? undefined : optionalString(config.tenantId, 'tenantId', violations),
    knowledgeBaseIds: stringList(config.knowledgeBaseIds, 'knowledgeBaseIds', violations) ?? [],
    agentId: optionalString(config.agentId, 'agentId', violations),
    maxUploadBytes,
    maxResults: positiveInt(config.maxResults, 'maxResults', violations) ?? DEFAULTS.maxResults,
    maxChunkChars: positiveInt(config.maxChunkChars, 'maxChunkChars', violations) ?? DEFAULTS.maxChunkChars,
    requestTimeoutMs: positiveInt(config.requestTimeoutMs, 'requestTimeoutMs', violations) ?? DEFAULTS.requestTimeoutMs,
    chatTimeoutMs: positiveInt(config.chatTimeoutMs, 'chatTimeoutMs', violations) ?? DEFAULTS.chatTimeoutMs,
    resourceUrls: resourceUrls === 'public' ? 'public' : 'handle',
    toolPrefix,
    tools: {
      listKnowledgeBases: toggle(toolToggles.listKnowledgeBases, 'tools.listKnowledgeBases', true, violations),
      search: toggle(toolToggles.search, 'tools.search', true, violations),
      readDocument: toggle(toolToggles.readDocument, 'tools.readDocument', true, violations),
      upload: toggle(toolToggles.upload, 'tools.upload', true, violations),
      ask: toggle(toolToggles.ask, 'tools.ask', true, violations),
    },
  }

  if (!Object.values(resolved.tools).some(Boolean)) {
    violations.push('at least one tool must stay enabled; remove the plugin row instead of disabling all of them')
  }
  if (violations.length > 0) throw new ConfigError(violations)
  return resolved
}
