import React, { useEffect, useId, useState, useSyncExternalStore } from 'react'
import css from './Settings.css'
import panelCss from './Panel.css'
import { en, zh } from './messages.js'
import { enterpriseApiRoot, normalizeBaseUrl } from '../src/config.ts'
import { readEnterpriseConnection } from './enterprise-connection.js'
import { WeKnoraPanel } from './Panel.jsx'

export { WeKnoraPanel }

const sectionId = 'weknora'
const namespace = 'weknoraSettings'

function KnowledgeIcon({ size = 16 }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 4.5c3-.8 5.8-.3 8 1.6 2.2-1.9 5-2.4 8-1.6v14c-3-.8-5.8-.3-8 1.5-2.2-1.8-5-2.3-8-1.5z M12 6.1V20" />
  </svg>
}

// A deployment can supply a service URL in its Cordis row. Show only plain
// endpoints so a legacy URL containing credentials is never rendered as a hint.
function displayEndpoint(value) {
  if (typeof value !== 'string' || !value.trim() || /[?#\\\u0000-\u001f]/u.test(value)) return ''
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? value.trim() : ''
  } catch {
    return ''
  }
}

function fields(value = {}) {
  return {
    authMode: value.authMode || 'api-key',
    endpoint: value.endpoint || '',
    tenantId: value.tenantId || '',
    agentId: value.agentId || '',
    knowledgeBaseIds: (value.knowledgeBaseIds || []).join(', '),
    secret: '',
    clearSecret: false,
  }
}

function changes(original, current) {
  const ops = []
  function set(field, value) { ops.push({ op: 'set', path: [field], value }) }
  for (const field of ['authMode', 'endpoint', 'tenantId', 'agentId']) {
    if (field === 'tenantId' && current.authMode === 'enterprise-session') continue
    const value = current[field].trim()
    if (value !== original[field].trim()) set(field, value)
  }
  const ids = text => text.split(/[,，\n]/u).map(id => id.trim()).filter(Boolean)
  const nextIds = ids(current.knowledgeBaseIds)
  if (JSON.stringify(nextIds) !== JSON.stringify(ids(original.knowledgeBaseIds))) set('knowledgeBaseIds', nextIds)

  const endpoint = current.endpoint.trim()
  if (current.authMode === 'api-key' && current.secret.trim()) {
    set('credential', JSON.stringify([endpoint, current.secret.trim()]))
  } else if (current.clearSecret || endpoint !== original.endpoint.trim()) {
    set('credential', '')
  }
  return ops
}

function Field({ name, hint, children }) {
  const id = useId()
  return <div className="wkn-field">
    <div className="wkn-field-text">
      <label htmlFor={id}>{name}</label>
      {hint && <p className="wkn-hint" id={id + '-hint'}>{hint}</p>}
    </div>
    <div className="wkn-control">{children({ id, 'aria-describedby': hint ? id + '-hint' : undefined })}</div>
  </div>
}

function useEnterpriseConnection(enabled) {
  const [connection, setConnection] = useState(null)
  useEffect(() => {
    setConnection(null)
    if (!enabled) return
    let request
    let expiry
    function refresh() {
      request?.abort()
      clearTimeout(expiry)
      setConnection(null)
      const controller = new AbortController()
      request = controller
      const page = document.querySelector('link[rel="dsh-enterprise-session"]')?.href
      readEnterpriseConnection(page, window.location.origin, controller.signal).then(result => {
        if (controller.signal.aborted) return
        setConnection(result)
        if (result.expiresAt) expiry = setTimeout(refresh, Math.max(1, result.expiresAt - Date.now()))
      }, () => { if (!controller.signal.aborted) setConnection({ status: 'unavailable' }) })
    }
    refresh()
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('dsh-enterprise-session') : null
    if (channel) channel.onmessage = refresh
    window.addEventListener('focus', refresh)
    return () => {
      request?.abort()
      clearTimeout(expiry)
      channel?.close()
      window.removeEventListener('focus', refresh)
    }
  }, [enabled])
  return enabled ? connection : null
}

function Editor({ state, face, allowed, t }) {
  const [draft, setDraft] = useState(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [editingEndpoint, setEditingEndpoint] = useState(false)
  const original = draft?.original ?? fields(state.value)
  const current = draft?.current ?? original
  const enterprise = current.authMode === 'enterprise-session'
  const connection = useEnterpriseConnection(enterprise)
  const stale = draft !== null && draft.revision !== state.revision
  const writable = state.writable && allowed && Number.isInteger(state.revision)
  const disabled = !writable || saving
  const endpointChanged = original.endpoint.trim() !== current.endpoint.trim()

  function update(patch) {
    setDraft(previous => ({
      original: previous?.original ?? original,
      current: { ...(previous?.current ?? original), ...patch },
      revision: previous?.revision ?? state.revision,
    }))
    setMessage('')
  }

  function discard() {
    setDraft(null)
    setMessage('')
  }

  async function save(event) {
    event.preventDefault()
    if (!draft || stale || disabled || !face.canWrite()) return
    const live = face.getSnapshot()
    if (!live.writable || live.status !== 'ready' || live.revision !== draft.revision) {
      setMessage('conflict')
      return
    }
    const endpoint = current.endpoint.trim()
    if (endpoint && !displayEndpoint(endpoint)) {
      setMessage('invalidEndpoint')
      return
    }
    if (enterprise && endpoint) {
      try {
        const pinned = enterpriseApiRoot(normalizeBaseUrl(endpoint))
        if (connection?.baseUrl && pinned !== connection.baseUrl) {
          setMessage('bindingMismatch')
          return
        }
      } catch {
        setMessage('enterpriseEndpointError')
        return
      }
    }
    if (!enterprise && current.secret.trim() && !endpoint) {
      setMessage('keyNeedsEndpoint')
      return
    }
    const ops = changes(original, current)
    if (!ops.length) { discard(); return }
    setSaving(true)
    try {
      const accepted = await face.mutate(ops, draft.revision)
      if (accepted) {
        setDraft(null)
        setMessage('saved')
      } else {
        setMessage(face.getSnapshot().revision !== draft.revision ? 'conflict' : 'failed')
      }
    } catch {
      setMessage('failed')
    } finally {
      setSaving(false)
    }
  }

  function input(field, label, hint, props = {}) {
    return <Field name={t(label)} hint={t(hint)}>{accessibility =>
      <input className="wkn-input" type="text" value={current[field]} disabled={disabled}
        onChange={event => update({ [field]: event.target.value })} {...props} {...accessibility} />}
    </Field>
  }

  const deploymentUrl = displayEndpoint(state.value?.baseUrl)
  const inheritedEndpoint = enterprise && !editingEndpoint ? deploymentUrl || connection?.baseUrl : ''
  const configuredEndpoint = current.endpoint.trim() || deploymentUrl
  const bindingMismatch = enterprise && connection?.baseUrl && configuredEndpoint
    && normalizeBaseUrl(configuredEndpoint) !== connection.baseUrl
  const feedback = stale && !saving ? 'conflict' : message
  return <form onSubmit={save}>
    {!writable && <p className="wkn-feedback" role="status">{t('readonly')}</p>}
    <section className="wkn-section">
      <h3>{t('connection')}</h3>
      <div className="wkn-card">
        <Field name={t('authMode')} hint={enterprise ? t('enterpriseHint') : null}>{accessibility =>
          <select className="wkn-input" value={current.authMode} disabled={disabled}
            onChange={event => update({ authMode: event.target.value, secret: '', clearSecret: false })} {...accessibility}>
            <option value="api-key">{t('apiKeyMode')}</option>
            <option value="enterprise-session">{t('enterpriseMode')}</option>
          </select>}
        </Field>
        <Field name={t('endpoint')} hint={t(enterprise ? 'enterpriseEndpointHint' : 'keyEndpointHint')}>{accessibility => <>
          <input className="wkn-input" type="url" spellCheck={false} disabled={disabled}
            value={current.endpoint || inheritedEndpoint || ''} placeholder={enterprise ? t('boundEndpoint') : deploymentUrl || t('deploymentEndpoint')}
            onChange={event => { setEditingEndpoint(true); update({ endpoint: event.target.value }) }}
            onBlur={() => setEditingEndpoint(false)} {...accessibility} />
          {enterprise && connection?.status === 'resolved' && !connection.authorizationReady &&
            <span className="wkn-hint" role="status">{t('enterpriseAccessUnavailable')}</span>}
          {enterprise && connection?.status && connection.status !== 'resolved' &&
            <span className="wkn-hint" role="status">{t(connection.status === 'signedOut' ? 'signInAgain'
              : connection.status === 'unconfigured' ? 'noEnterpriseEndpoint' : 'connectionUnavailable')}</span>}
          {bindingMismatch && <div className="wkn-tools"><span className="wkn-hint">{t('bindingMismatch')} <bdi>{connection.baseUrl}</bdi></span>
            {writable && <button className="wkn-button" type="button" disabled={saving}
              onClick={() => update({ endpoint: deploymentUrl && normalizeBaseUrl(deploymentUrl) !== connection.baseUrl ? connection.baseUrl : '' })}>
              {t('useEnterpriseEndpoint')}</button>}
          </div>}
        </>}</Field>
        {!enterprise && <Field name={t('apiKey')} hint={t('keyHint')}>{accessibility => <>
          <input className="wkn-input" type="password" autoComplete="new-password" spellCheck={false}
            disabled={disabled || current.clearSecret} value={current.secret}
            placeholder={t(current.clearSecret ? 'pendingClear' : 'keepKey')}
            onChange={event => update({ secret: event.target.value })} {...accessibility} />
          {writable && <div className="wkn-tools">
            <button className="wkn-button" type="button" disabled={saving}
              onClick={() => update({ clearSecret: !current.clearSecret, secret: '' })}>
              {t(current.clearSecret ? 'undoRemove' : 'removeKey')}
            </button>
            {endpointChanged && !current.secret && !current.clearSecret && <span className="wkn-hint">{t('changedEndpoint')}</span>}
          </div>}
        </>}</Field>}
      </div>
    </section>
    <details><summary>{t('advanced')}</summary>
      <div className="wkn-card">
        {!enterprise && input('tenantId', 'tenantId', 'tenantHint')}
        {input('knowledgeBaseIds', 'knowledgeBaseIds', 'idsHint')}
        {input('agentId', 'agentId', 'agentHint')}
      </div>
    </details>
    {writable && <div className="wkn-tools">
      <button className="wkn-button wkn-save" type="submit" disabled={!draft || saving || stale}>{t(saving ? 'saving' : 'save')}</button>
      {draft && <button className="wkn-button" type="button" disabled={saving} onClick={discard}>{t('discard')}</button>}
    </div>}
    {feedback && <p className="wkn-feedback" role={feedback === 'saved' ? 'status' : 'alert'}>{t(feedback)}</p>}
  </form>
}

export function Settings({ face, t }) {
  const state = useSyncExternalStore(face.subscribe, face.getSnapshot)
  const allowed = useSyncExternalStore(face.subscribeWriteAccess, face.canWrite)
  return <section className="wkn-settings">
    <h2>{t('title')}</h2>
    {state.status === 'ready'
      ? <Editor key={String(allowed && state.writable)} {...{ state, face, allowed, t }} />
      : <p className="wkn-feedback" role="status">{t(state.status === 'loading' ? 'loading' : 'unavailable')}</p>}
  </section>
}

export const inject = ['slots', 'locale', 'configForms', 'remoteAccess']
export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(namespace, { zh, en }), 'WeKnora settings translations')
  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = css + '\n' + panelCss
    document.head.append(style)
    return () => style.remove()
  }, 'WeKnora styles')
  const t = ctx.locale.bind(namespace)
  const form = ctx.configForms.get('weknora')
  let writable = false
  const listeners = new Set()
  function setWritable(value) {
    writable = value
    for (const listener of listeners) listener()
  }
  ctx.remoteAccess.whenAccess('settings/mutate', () => {
    setWritable(true)
    return () => setWritable(false)
  })
  const face = {
    getSnapshot: () => form.getSnapshot(),
    subscribe: listener => form.subscribe(listener),
    mutate: (ops, revision) => form.mutate(ops, revision),
    canWrite: () => writable,
    subscribeWriteAccess(listener) { listeners.add(listener); return () => listeners.delete(listener) },
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: sectionId, order: 18, locale: namespace,
    label: () => t('title'), inject: () => ({ face }),
  }, Settings))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon', id: sectionId,
  }, KnowledgeIcon))
  ctx.slots.inject('main', function* () {
    yield ctx.slots.register({
      name: 'main',
      key: sectionId,
      locale: namespace,
    }, WeKnoraPanel)
    yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: sectionId,
      order: 18,
      label: () => t('panelNav'),
      locale: namespace,
    }, KnowledgeIcon))
  })
}
