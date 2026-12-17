/**
 * Structural types for the slice of the DeepSeek Harness contract this plugin
 * uses. Declaring them here keeps the package free of runtime dependencies on
 * harness internals: the shipped code only ever hands `ctx.tools.register()` a
 * plain object, so a harness release that adds optional definition fields does
 * not require a republish of this plugin.
 *
 * The shapes mirror `@deepseek-ai/dsh-tools` (`ToolDefinition`) and
 * `@deepseek-ai/dsh-llm` (`ContentBlock`, `ToolSchema`) as of dsh 0.1.0-rc.8.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'

/** Supported subset of JSON Schema that the harness tool registry accepts. */
export interface JsonSchemaNode {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null'
  properties?: Record<string, JsonSchemaNode>
  required?: string[]
  additionalProperties?: boolean
  items?: JsonSchemaNode
  enum?: (string | number | boolean | null)[]
  const?: string | number | boolean | null
  description?: string
  title?: string
}

/** Model-facing content block returned by `output.render`. */
export interface TextContentBlock {
  type: 'text'
  text: string
}

/** Execution context handed to a tool body. */
export interface ToolRunContext {
  readonly signal: AbortSignal
  readonly agent?: { readonly ctx?: ToolServices; readonly session?: unknown }
}

export interface EnterpriseWeknoraGrant {
  /** Verified by the Host against the deployment's WeKnora audience. */
  readonly baseUrl: string
  readonly accessToken: string
  /** Absolute expiration in Unix milliseconds. */
  readonly expiresAt: number
  /** The Host aborts in-flight requests on logout, revocation or session expiry. */
  readonly signal: AbortSignal
}

export interface EnterpriseWeknoraService {
  authorize(agent: NonNullable<ToolRunContext['agent']>, signal: AbortSignal): Promise<EnterpriseWeknoraGrant>
}

/** The `ctx.webServer` seam used to mount authenticated panel APIs when running inside DSH Web/Desktop. */
export interface WebServerPeer {
  readonly principal?: { readonly kind?: string }
}

export interface WebServerRoute {
  readonly kind: 'exact' | 'prefix'
  readonly path: string
  handler(req: IncomingMessage, res: ServerResponse, peer?: WebServerPeer): void | Promise<void>
}

export interface WebServerService {
  readonly protocol?: string
  register(route: WebServerRoute): () => void
}

/** Optional DSH capabilities are looked up in the executing scope when a call needs them. */
export interface ToolServices {
  get?(name: 'enterpriseWeknora'): EnterpriseWeknoraService | undefined
  get?(name: 'webServer'): WebServerService | undefined
  get?(name: 'fs'): WorkspaceFileSystem | undefined
  get?(name: 'workingDirectory'): { ensure(agent: NonNullable<ToolRunContext['agent']>, signal: AbortSignal): Promise<string> } | undefined
  get?(name: 'attachments'): unknown
}

type FileInfo = { type: string; size?: number; version: string }

/** Structural slice of the DSH filesystem service. Resolved targets are opaque to this plugin. */
export interface WorkspaceFileSystem {
  resolve(path: string, options: { cwd?: string; signal: AbortSignal }): Promise<unknown>
  contains(parent: unknown, child: unknown): boolean
  lstat(path: string, options: { cwd: string }, signal: AbortSignal): Promise<FileInfo | undefined>
  stat(target: unknown, signal: AbortSignal): Promise<FileInfo | undefined>
  readBytes(target: unknown, signal: AbortSignal, maxBytes: number): Promise<Uint8Array>
}

/** One registered model-facing tool. */
export interface ToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: JsonSchemaNode
  readonly output: {
    readonly schema: JsonSchemaNode
    render(args: unknown, value: unknown): TextContentBlock[]
  }
  execute(args: unknown, exec: ToolRunContext): Promise<unknown>
  readonly timeoutMs?: number
  presentCall?(args: unknown): { card: 'generic'; kind: 'edit'; title: string }
  isConcurrencySafe?(args: unknown): boolean
}

/** The `ctx.tools` service seam. */
export interface ToolRegistry {
  register(definition: ToolDefinition): () => void
}

/** The slice of the Cordis context this plugin injects. */
export interface HarnessContext extends ToolServices {
  readonly tools: ToolRegistry
  readonly webServer?: WebServerService
  readonly fiber?: unknown
  inject?(services: readonly string[], callback: (scoped: HarnessContext) => unknown): unknown
  effect?(callback: () => (() => void) | void, label?: string): unknown
  on?(event: 'internal/config', listener: (fiber: unknown, next: () => unknown) => unknown, options: { prepend: boolean }): unknown
  on?(event: 'loader/volatile-update', listener: () => void): unknown
  emit?(event: 'tools/change'): unknown
  readonly logger?: {
    info(...args: unknown[]): void
    warn(...args: unknown[]): void
  }
}
