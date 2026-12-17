// Optional browser regression test. Put playwright-core, react and react-dom on
// NODE_PATH or install them locally, then run after building the client bundle.
// DSH_MOBILE_PACKAGE optionally points to the unpacked Mobile plugin.
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, join } from 'node:path'
import { buildSync } from 'esbuild'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const bundle = readFileSync(process.env.WEKNORA_BUNDLE || new URL('../../client/client.js', import.meta.url), 'utf8')
const react = buildSync({
  stdin: { contents: 'window.React = require("react"); window.createRoot = require("react-dom/client").createRoot', resolveDir: process.cwd() },
  nodePaths: (process.env.NODE_PATH || '').split(delimiter).filter(Boolean),
  bundle: true, write: false, platform: 'browser', define: { 'process.env.NODE_ENV': '"production"' },
}).outputFiles[0].text
let hostCSS = '@media(pointer:coarse){[data-slot="main"] :is(button,select,input:not([type=file])){min-width:44px!important;min-height:44px!important}}'
if (process.env.DSH_MOBILE_PACKAGE) {
  const layout = readFileSync(join(process.env.DSH_MOBILE_PACKAGE, 'lib/mobile-layout.js'), 'utf8')
  const touch = layout.match(/@media\(pointer:coarse\)\{\s*\.dshm-main\[data-dsh-panel="1"\][\s\S]*?\n\}/)
  assert.ok(touch, 'Mobile touch adaptation changed, check compatibility')
  hostCSS = touch[0]
}
const sample = ['企业简介.md', '产品使用手册.pdf', '研发中心项目阶段性总结及知识库使用说明.docx',
  '供应商服务规范.docx', '员工常见问题与解答', '供应商服务指南.xlsx']
const docs = Array.from({ length: 22 }, (_, i) => ({
  id: String(i + 1), title: i === 9 ? 'documentation-' + 'example'.repeat(9) + '.docx' : sample[i % sample.length],
  type: i === 4 ? 'manual' : 'file',
  parse_status: i === 3 ? 'processing' : 'completed',
  file_name: i === 9 ? 'version-' + 'abcdefg'.repeat(8) + '.docx' : undefined,
  description: i === 9 ? '示例摘要，用于验证多段文本在小屏上的卡片高度。'.repeat(4) : undefined,
  file_size: (i + 1) * 5632, updated_at: '2026-12-04T14:15:00',
}))
const kbs = Array.from({ length: 7 }, (_, i) => ({
  id: 'kb-' + i, name: i === 0 ? '企业核心知识库' : '产品与服务知识库 ' + (i + 1),
  knowledge_count: i === 0 ? 19 : 22,
}))
const browser = await chromium.launch({
  headless: true, executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--disable-background-networking'],
})
const output = process.env.SCREENSHOT_DIR
if (output) mkdirSync(output, { recursive: true })

async function check(width, height, scheme, lang = 'zh') {
  const mobile = width <= 860
  const page = await browser.newPage({
    viewport: { width, height }, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile,
    colorScheme: scheme, locale: lang === 'zh' ? 'zh-CN' : 'en-US',
  })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const params = url.searchParams
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html>
      <html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>html{color-scheme:light dark;font:14px -apple-system,BlinkMacSystemFont,sans-serif}
      body{margin:0;color:CanvasText;background:Canvas;--dsw-alias-label-secondary:light-dark(#656971,#bcc0c9);--dsw-alias-brand-primary:light-dark(#17181b,#465ecb)}
      .dshm-mainContent{position:relative;height:calc(100dvh - 48px);overflow:hidden} [data-slot=main]{height:100%}
      .nav{height:47px;display:flex;align-items:center;padding-inline:16px;border-bottom:1px solid #8884}
      ${mobile ? hostCSS : ''}</style></head><body class="dshm-shell">
      <div class="dshm-main" data-dsh-panel="1"><div class="nav">${lang === 'zh' ? '‹　返回会话' : '‹　Back to chat'}</div>
      <div class="dshm-mainContent"><div data-slot="main"></div></div></div></body></html>` })
    const json = data => route.fulfill({ json: data })
    switch (url.pathname.split('/').pop()) {
      case 'knowledge-bases': return json({ knowledgeBases: kbs, authMode: 'enterprise-session' })
      case 'documents': {
        const total = params.get('kb_id') === 'kb-0' ? 19 : 22
        const offset = (Number(params.get('page')) - 1) * 20
        return json({ documents: docs.slice(offset, Math.min(total, offset + 20)), total })
      }
      case 'document': {
        const doc = docs[Number(params.get('id')) - 1]
        if (doc.id === '6') return route.fulfill({ status: 404, json: { error: 'Document unavailable' } })
        return json({ document: doc, chunks: [{ id: 'c1', content: '文档示例。'.repeat(140) }], totalChunks: 1 })
      }
      case 'search': return json({ query: request.postDataJSON().query, documents: docs.slice(1, 5), results: [] })
      default: return route.abort()
    }
  })
  await page.goto('https://plugin.test/')
  await page.addScriptTag({ content: react })
  await page.evaluate(() => { window.__ModuleLoader__ = { load(entry) { window.entry = entry } } })
  await page.addScriptTag({ content: bundle })
  await page.evaluate(locale => {
    const plugin = window.entry.factory(id => { if (id === 'react') return window.React; throw Error(id) })
    let messages
    plugin.apply({
      effect(fn) { fn() }, configForms: { get() { return {} } }, slots: { inject() {} },
      remoteAccess: { whenAccess() {} },
      locale: { register(_, dict) { messages = dict[locale] }, bind() { return key => messages[key] } },
    })
    window.createRoot(document.querySelector('[data-slot=main]')).render(window.React.createElement(plugin.WeKnoraPanel, { t: key => messages[key] }))
  }, lang)
  const card = page.locator('.wkn-doc-card')
  await card.nth(18).waitFor()
  const shot = async name => {
    if (output) await page.screenshot({ animations: 'disabled', path: join(output, [lang, width, height, scheme, name].join('-') + '.png') })
  }
  await shot('list')
  const checkLayout = async () => {
    const faults = await page.evaluate(() => {
      const issues = []
      const rect = node => node.getBoundingClientRect()
      for (const node of document.querySelectorAll('.wkn-panel, .wkn-view, .wkn-detail-pane, .wkn-doc-pane, .wkn-doc-scroll, .wkn-doc-card, .wkn-modal')) {
        if (node.clientWidth && node.scrollWidth > node.clientWidth + 1) issues.push(node.className + ' overflows by ' + (node.scrollWidth - node.clientWidth))
      }
      let bottom = -Infinity
      for (const node of document.querySelectorAll('.wkn-doc-card')) {
        const box = rect(node)
        if (box.top < bottom - 1 || node.scrollHeight > node.clientHeight + 1) issues.push('overlap ' + node.textContent.slice(0, 20))
        bottom = box.bottom
        for (const child of node.children) {
          if (rect(child).bottom > box.bottom + 1 || rect(child).top < box.top - 1) issues.push('outside card ' + child.className)
        }
      }
      return issues
    })
    assert.deepEqual(faults, [], width + 'px ' + faults.slice(0, 3).join(', '))
  }
  await checkLayout()
  assert.equal(await page.locator('.wkn-kb-picker').isVisible(), mobile)
  assert.equal(await page.locator('.wkn-kb-rail').isVisible(), !mobile)
  if (mobile) {
    assert.equal(await page.locator('.wkn-kb-picker option').count(), 7)
    const view = page.locator('.wkn-view')
    await card.nth(9).scrollIntoViewIfNeeded()
    const top = await view.evaluate(node => node.scrollTop)
    await card.nth(9).click()
    await page.locator('.wkn-detail-title-row').waitFor()
    await shot('detail')
    await checkLayout()
    const back = page.locator('.wkn-detail-nav button')
    assert.equal(await back.evaluate(el => el.getBoundingClientRect().top >= 47 && el.getBoundingClientRect().bottom < innerHeight), true)
    await back.click()
    assert.equal(await view.evaluate(node => node.scrollTop), top)
    await card.nth(5).click()
    await page.locator('.wkn-detail-pane .wkn-error-box').waitFor()
    await back.click()
    await card.nth(4).click()
    await page.locator('.wkn-manual-form').waitFor()
    await checkLayout()
    await back.click()
    await page.locator('.wkn-kb-picker select').selectOption('kb-1')
    await card.nth(19).waitFor()
    await page.locator('.wkn-pager button').last().click()
    await page.waitForFunction(() => document.querySelectorAll('.wkn-doc-card').length === 2)
    assert.equal(await view.evaluate(node => node.scrollTop), 0)
    await page.locator('.wkn-header-search input').fill('软件产品')
    await page.locator('.wkn-header-search button').click()
    await page.locator('.wkn-search-section-title').waitFor()
    await checkLayout()
    await page.locator('.wkn-search-head button').click()
    await page.locator('.wkn-header-actions button').nth(1).click()
    await page.locator('.wkn-modal').waitFor()
    await checkLayout()
    await page.locator('.wkn-modal-head button').click()
  } else {
    await card.nth(2).click()
    await page.locator('.wkn-detail-title-row').waitFor()
    await checkLayout()
    await page.locator('.wkn-detail-title-row button').click()
  }
  assert.deepEqual(errors, [])
  console.log('PASS', width, height, scheme, lang)
  await page.close()
}
try {
  for (const args of [[393, 852, 'light'], [320, 568, 'light'], [360, 780, 'dark'], [430, 932, 'light'],
    [844, 390, 'light'], [768, 1024, 'dark'], [360, 740, 'light', 'en'], [1024, 768, 'light'], [1366, 900, 'dark']]) await check(...args)
} finally { await browser.close() }
