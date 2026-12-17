import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

test('built client bundle registers Settings section AND left-sidebar WeKnora panel cleanly', () => {
  const code = fs.readFileSync(new URL('../client/client.js', import.meta.url), 'utf8')
  let loaded = null
  const appendedStyles = []

  const sandbox = {
    console,
    URL,
    setTimeout,
    clearTimeout,
    window: {
      location: { origin: 'http://127.0.0.1:4000' },
      addEventListener() {},
      removeEventListener() {},
      __ModuleLoader__: {
        load(entry) { loaded = entry },
      },
    },
    document: {
      baseURI: 'http://127.0.0.1:4000/',
      querySelector() { return null },
      createElement(tag) {
        return { tag, textContent: '', removed: false, remove() { this.removed = true } }
      },
      head: {
        append(node) { appendedStyles.push(node) },
      },
    },
  }

  vm.runInNewContext(code, sandbox, { filename: 'client.js' })
  assert.equal(loaded?.id, '@wxg-prc-cpg/dsh-weknora')

  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    Fragment: Symbol('Fragment'),
    useCallback: fn => fn,
    useEffect() {},
    useId: () => 'id-1',
    useMemo: fn => fn(),
    useRef: v => ({ current: v }),
    useState: v => [v, () => {}],
    useSyncExternalStore: () => ({ status: 'loading' }),
  }
  const exportsObj = loaded.factory(id => {
    if (id === 'react') return fakeReact
    throw new Error(`unexpected require: ${id}`)
  })

  assert.equal(typeof exportsObj.apply, 'function')
  assert.equal(typeof exportsObj.Settings, 'function')
  assert.equal(typeof exportsObj.WeKnoraPanel, 'function')

  const dictionaries = {}
  const registrations = []
  const disposers = []

  function runSlotInjector(fn) {
    const res = fn()
    if (res && typeof res[Symbol.iterator] === 'function') {
      const inner = []
      for (const item of res) {
        if (typeof item === 'function') inner.push(item)
      }
      return () => { for (const d of inner) d() }
    }
    return typeof res === 'function' ? res : () => {}
  }

  const ctx = {
    effect(fn) {
      const clean = fn()
      if (typeof clean === 'function') disposers.push(clean)
    },
    locale: {
      register(ns, dict) { dictionaries[ns] = dict; return () => { delete dictionaries[ns] } },
      bind(ns) { return key => dictionaries[ns]?.zh?.[key] ?? key },
    },
    configForms: {
      get() {
        return {
          getSnapshot: () => ({ status: 'loading' }),
          subscribe: () => () => {},
          mutate: async () => true,
        }
      },
    },
    remoteAccess: {
      whenAccess() {},
    },
    slots: {
      register(options, component) {
        const rec = { options, component, disposed: false }
        registrations.push(rec)
        return () => { rec.disposed = true }
      },
      inject(_name, fn) {
        const d = runSlotInjector(fn)
        disposers.push(d)
        return d
      },
    },
  }

  exportsObj.apply(ctx)

  // Verify CSS contains both settings and panel styles
  assert.equal(appendedStyles.length, 1)
  assert.match(appendedStyles[0].textContent, /\.wkn-settings/)
  assert.match(appendedStyles[0].textContent, /\.wkn-panel/)

  // Verify settings + sidebar panel registrations
  const settingsSec = registrations.find(r => r.options.name === 'settings.section' && r.options.id === 'weknora')
  const settingsIcon = registrations.find(r => r.options.name === 'settings.section.icon' && r.options.id === 'weknora')
  const mainPanel = registrations.find(r => r.options.name === 'main' && r.options.key === 'weknora')
  const sidebarNav = registrations.find(r => r.options.name === 'sidebar.panellist' && r.options.id === 'weknora')

  assert.ok(settingsSec, 'expected settings.section registration')
  assert.ok(settingsIcon, 'expected settings.section.icon registration')
  assert.ok(mainPanel, 'expected main panel registration')
  assert.equal(mainPanel.component, exportsObj.WeKnoraPanel)
  assert.ok(sidebarNav, 'expected sidebar.panellist registration')
  assert.equal(sidebarNav.options.label(), '知识库')
  assert.equal(sidebarNav.options.order, 18)

  // Verify clean disposal
  for (const d of disposers) d()
  assert.equal(appendedStyles[0].removed, true)
  assert.ok(registrations.every(r => r.disposed), 'all slot registrations should dispose cleanly')
})
