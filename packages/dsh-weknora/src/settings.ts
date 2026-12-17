/** The DSH profile form and its resolved, per-deployment configuration. */
import Schema from '@deepseek-ai/schemastery'
import { ConfigError, normalizeBaseUrl, resolveConfig } from './config.ts'
import type { Config, ResolvedConfig } from './config.ts'

export const settingsSchema = Schema.object({
  authMode: Schema.union(['api-key', 'enterprise-session']).default('api-key').volatile(),
  endpoint: Schema.string().volatile(),
  // A single secret field keeps the key and its intended destination inseparable
  // even for a settings client issuing its own path-addressed mutations.
  credential: Schema.string().role('secret').volatile(),
  tenantId: Schema.string().volatile(),
  knowledgeBaseIds: Schema.array(Schema.string()).volatile(),
  agentId: Schema.string().volatile(),
  // Existing Cordis rows and environment variables supply these as a pair.
  baseUrl: Schema.string(),
  apiKey: Schema.string().role('secret'),
  maxResults: Schema.number(),
  maxChunkChars: Schema.number(),
  maxUploadBytes: Schema.number(),
  requestTimeoutMs: Schema.number(),
  chatTimeoutMs: Schema.number(),
  resourceUrls: Schema.union(['handle', 'public']),
  toolPrefix: Schema.string(),
  tools: Schema.object({
    listKnowledgeBases: Schema.boolean(), search: Schema.boolean(), readDocument: Schema.boolean(),
    upload: Schema.boolean(), ask: Schema.boolean(),
  }),
})

function endpointUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) throw new ConfigError(['a service address is required'])
  try {
    const url = new URL(normalizeBaseUrl(raw))
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || /[?#\\\u0000-\u001f]/u.test(raw)) throw new Error()
    return url.href.replace(/\/+$/, '')
  } catch {
    throw new ConfigError(['endpoint must be an HTTP(S) service address without credentials, a query or a fragment'])
  }
}

function credentialForRoot(secret: unknown, baseUrl: string | undefined): string | undefined {
  if (secret === '') return undefined
  try {
    const pair: unknown = typeof secret === 'string' ? JSON.parse(secret) : null
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[1] !== 'string' || !pair[1].trim()
      || /[\r\n]/u.test(pair[1])) throw new Error()
    const pinned = endpointUrl(pair[0])
    return pinned === baseUrl ? pair[1].trim() : undefined
  } catch {
    // Never include a parse error or the raw secret in UI or loader diagnostics.
    throw new ConfigError(['the saved API key must include its WeKnora service address'])
  }
}

/** Accept an ordinary plugin row (CLI/tests) as well as Cordis live references. */
export function resolveSettings(input: unknown): ResolvedConfig {
  if (input != null && (typeof input !== 'object' || Array.isArray(input))) throw new ConfigError(['config must be an object'])
  const values = Object.fromEntries(Object.entries(input ?? {}).map(([key, value]) => [
    key, value != null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value,
  ])) as Config
  const override = values.endpoint == null || values.endpoint === '' ? undefined : endpointUrl(values.endpoint)
  const resolved = resolveConfig(override === undefined ? values : { ...values, baseUrl: override })
  if (values.credential !== undefined) {
    const key = credentialForRoot(values.credential, resolved.baseUrl)
    resolved.apiKey = resolved.authMode === 'api-key' ? key : undefined
  } else if (override !== undefined && resolved.apiKey !== undefined) {
    // The original row's key is usable only at the original row's API root.
    if (resolveConfig(values).baseUrl !== resolved.baseUrl) resolved.apiKey = undefined
  }
  return resolved
}
