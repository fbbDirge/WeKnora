/**
 * WeKnora file uploads, retrieval, document reading and cited answers for DeepSeek Harness.
 * @module dsh-weknora
 */

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { WeknoraClient } from './client.ts'
import type { Config as PluginConfig, ResolvedConfig } from './config.ts'
import { resolveSettings, settingsSchema } from './settings.ts'
import type { HarnessContext } from './harness.ts'
import { registerWeKnoraPanelApi } from './panel-api.ts'
import { createTools } from './tools.ts'

export const name = 'dsh-weknora'

/** Cordis waits for the tool registry before applying this plugin. */
export const inject = ['tools'] as const

export type Config = PluginConfig
export const Config = settingsSchema
export { ConfigError, normalizeBaseUrl, resolveConfig } from './config.ts'
export { WeknoraApiError, WeknoraClient } from './client.ts'
export { registerWeKnoraPanelApi } from './panel-api.ts'
export { createTools } from './tools.ts'

/**
 * Register the configured tools. Each registration is an effect, so unloading
 * or reconfiguring the plugin withdraws the tools without a restart.
 * @param ctx - the Cordis context, with `ctx.tools` injected.
 * @param config - the plugin's `config` row; validated here so a typo fails the load.
 */
function resolveDshHome(): string {
  const configured = process.env.DSH_HOME?.trim()
  if (!configured) return join(homedir(), '.dsh')
  if (configured === '~') return homedir()
  if (configured.startsWith('~/') || configured.startsWith('~\\')) return resolve(join(homedir(), configured.slice(2)))
  return resolve(configured)
}

function enterpriseConfigRequestsSession(): boolean {
  try {
    const filePath = join(resolveDshHome(), 'enterprise-config.json')
    if (!existsSync(filePath)) return false
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { env?: Record<string, unknown> }
    const env = parsed?.env
    if (!env || typeof env !== 'object') return false
    if (env.WEKNORA_AUTH_MODE === 'enterprise-session') return true
    if (env.DSH_ENTERPRISE_WEKNORA_PROFILE_MODE === 'employee') return true
    return Boolean(env.DSH_ENTERPRISE_WEKNORA_BINDING || env.DSH_ENTERPRISE_MARKET_BINDING)
  } catch {
    return false
  }
}

function unwrapRawConfig(input: unknown): Record<string, unknown> {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) return {}
  return Object.fromEntries(Object.entries(input as Record<string, unknown>).map(([key, value]) => [
    key, value != null && typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function'
      ? (value as { get: () => unknown }).get()
      : value,
  ]))
}

export function apply(ctx: HarnessContext, config: unknown): void {
  let enterpriseAvailable = Boolean(ctx.get?.('enterpriseWeknora'))
  const resolveEffective = (raw: unknown): ResolvedConfig => {
    const base = resolveSettings(raw)
    // On unmodified official DSH Desktop without OS env vars, auto-switch to enterprise-session
    // whenever `enterpriseWeknora` (or `$DSH_HOME/enterprise-config.json`) is active and no manual API key is set.
    if (base.authMode === 'api-key' && !base.apiKey && (enterpriseAvailable || enterpriseConfigRequestsSession())) {
      const plain = unwrapRawConfig(raw)
      const explicitBase = typeof plain.endpoint === 'string' && plain.endpoint.trim()
        ? plain.endpoint
        : (typeof plain.baseUrl === 'string' && plain.baseUrl.trim() ? plain.baseUrl : undefined)
      return resolveSettings({ ...plain, authMode: 'enterprise-session', baseUrl: explicitBase, endpoint: undefined })
    }
    return base
  }
  let resolved: ResolvedConfig = resolveEffective(config)
  let sharedClient: WeknoraClient | undefined = resolved.authMode === 'api-key' ? new WeknoraClient(resolved) : undefined
  const definitions = () => {
    resolved = resolveEffective(config)
    sharedClient = resolved.authMode === 'api-key' ? new WeknoraClient(resolved) : undefined
    return createTools(sharedClient, resolved, ctx)
  }
  let active = definitions()
  // Names and switches are ordinary Cordis fields. Live connection/scope edits
  // replace clients and their KB caches while retaining the registered handles.
  active.forEach((initial, index) => {
    ctx.tools.register({
      ...initial,
      get description() { return active[index]!.description },
      get parameters() { return active[index]!.parameters },
      execute: (args, exec) => active[index]!.execute(args, exec),
    })
  })

  // React dynamically when `dsh-enterprise-login` mounts or unmounts `enterpriseWeknora` in any load order,
  // unless an explicit manual API key is configured.
  if (typeof ctx.inject === 'function' && !resolved.apiKey) {
    ctx.inject(['enterpriseWeknora'], scoped => {
      scoped.effect?.(() => {
        enterpriseAvailable = true
        active = definitions()
        ctx.emit?.('tools/change')
        return () => {
          enterpriseAvailable = false
          active = definitions()
          ctx.emit?.('tools/change')
        }
      }, 'dsh-weknora: enterprise session auto-activation')
    })
  }

  // Mount the visual sidebar workbench API whenever DSH's webServer is available.
  const panelDeps = {
    getConfig: () => resolved,
    getApiKeyClient: () => sharedClient,
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], scoped => {
      const ws = scoped.webServer ?? scoped.get?.('webServer')
      if (!ws) return
      const dispose = registerWeKnoraPanelApi(scoped, ws, panelDeps)
      scoped.effect?.(() => dispose, 'dsh-weknora: panel api')
    })
  } else {
    const directWebServer = ctx.webServer ?? ctx.get?.('webServer')
    if (directWebServer) {
      const dispose = registerWeKnoraPanelApi(ctx, directWebServer, panelDeps)
      ctx.effect?.(() => dispose, 'dsh-weknora: panel api')
    }
  }

  // Run outside the loader's interpolation and schema hooks: the candidate may
  // contain the shipped patch's !!js expressions until those hooks return.
  ctx.on?.('internal/config', (fiber, next) => {
    const candidate = next()
    if (fiber === ctx.fiber) resolveSettings(candidate)
    return candidate
  }, { prepend: true })
  ctx.on?.('loader/volatile-update', () => {
    active = definitions()
    ctx.emit?.('tools/change')
  })
  ctx.logger?.info(`dsh-weknora: registered ${active.map(tool => tool.name).join(', ')}`)
}
