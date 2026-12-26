(() => {
  const byId = id => document.getElementById(id)
  const nav = byId('navigation')
  const menu = document.querySelector('.menu')
  const primary = byId('primary')
  const device = navigator.userAgent
  const ios = /iPhone|iPad|iPod/.test(device) || (/Macintosh/.test(device) && navigator.maxTouchPoints > 1)
  const platform = ios ? 'ios' : /Android/.test(device) ? 'android' :
    /Windows/.test(device) ? 'win' : /Macintosh/.test(device) ? 'mac' : null

  // Keep every direct download accessible, even on unrecognised platforms.
  if (platform) {
    byId('guide-' + platform).checked = true
    const mobile = platform === 'android'
    const help = document.querySelector('.intro-help .text-link')
    if (ios) {
      primary.href = '#install'
      primary.dataset.guide = 'ios'
      const secondary = document.querySelector('.actions .secondary')
      secondary.href = '#downloads'
      secondary.querySelector('span').textContent = '全部下载'
      secondary.querySelector('use').setAttribute('href', '#down')
      const headerLink = document.querySelector('.mobile-link')
      delete headerLink.dataset.modal
      headerLink.href = '#install'
      headerLink.dataset.guide = 'ios'
      headerLink.querySelector('span').textContent = '手机连接'
      help.href = '#examples'
      help.dataset.scene = 'continue'
      help.querySelector('span').textContent = '续聊示例'
    } else {
      const target = byId(mobile ? 'mobile' : platform)
      target.classList.add('current')
      primary.href = target.querySelector('.get').href
      primary.download = ''
      help.dataset.guide = platform
      if (mobile) help.querySelector('span').textContent = '配对指南'
    }
    const label = { win: '下载 Windows 插件', mac: '下载 macOS 插件', android: '下载 Android 版', ios: '手机连接指南' }
    const mark = { win: 'windows', mac: 'apple', android: 'android', ios: 'phone' }
    primary.querySelector('span').textContent = label[platform]
    primary.querySelector('use').setAttribute('href', '#' + mark[platform])
    if (ios || mobile) {
      document.querySelector('.requirement').textContent = ios
        ? '扫描电脑配对码，无需安装 App'
        : 'DSH Mobile · Android 10 及以上'
    }
  }

  function setMenu(open) {
    menu.setAttribute('aria-expanded', String(open))
    menu.querySelector('use').setAttribute('href', open ? '#close' : '#menu')
    nav.classList.toggle('open', open)
  }
  menu.hidden = false
  menu.addEventListener('click', event => {
    const open = !nav.classList.contains('open')
    setMenu(open)
    if (open && event.detail === 0) nav.querySelector('a').focus()
  })
  document.querySelector('header').addEventListener('focusout', event => {
    if (nav.classList.contains('open') && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
      setMenu(false)
    }
  })
  document.addEventListener('click', event => {
    if (nav.classList.contains('open') && !menu.contains(event.target)) setMenu(false)
  })
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && nav.classList.contains('open')) {
      setMenu(false)
      menu.focus()
    }
  })
  const anchors = [...nav.querySelectorAll('a')]
  const sections = anchors.map(link => document.querySelector(link.hash))
  function updateNavigation() {
    const current = sections.filter(section => section.getBoundingClientRect().top <= 132).pop()
    const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2
    const active = atEnd ? anchors.length - 1 : Math.max(0, sections.indexOf(current))
    if (anchors[active].hasAttribute('aria-current')) return
    for (const anchor of anchors) anchor.removeAttribute('aria-current')
    anchors[active].setAttribute('aria-current', 'location')
  }
  window.addEventListener('scroll', updateNavigation, { passive: true })
  window.addEventListener('resize', updateNavigation)
  updateNavigation()

  for (const dialog of document.querySelectorAll('dialog')) {
    if (!dialog.showModal) continue
    for (const button of document.querySelectorAll('[data-modal="' + dialog.id + '"]')) {
      button.setAttribute('aria-haspopup', 'dialog')
      button.addEventListener('click', event => {
        event.preventDefault()
        if (dialog.id === 'market-preview' && !dialog.querySelector('img')) {
          dialog.append(button.querySelector('img').cloneNode())
        }
        dialog.showModal()
      })
    }
    dialog.querySelector('.close').addEventListener('click', () => dialog.close())
    dialog.addEventListener('click', event => {
      if (event.target.closest('a')) dialog.close()
      if (event.target !== dialog) return
      const bounds = dialog.getBoundingClientRect()
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close()
    })
  }
  const guides = { desktop: platform === 'mac' ? 'mac' : 'win', mobile: ios ? 'ios' : 'android' }
  for (const link of document.querySelectorAll('[data-guide]')) {
    link.addEventListener('click', event => {
      const guide = link.dataset.guide
      if (!event.defaultPrevented) byId('guide-' + (guides[guide] || guide)).checked = true
    })
  }

  // The static page includes every example and answer. Only collapse them
  // after their controls work, so a saved copy is also readable without JS.
  const picker = document.querySelector('.scene-picker')
  const tabs = [...picker.querySelectorAll('[role=tab]')]
  const panels = tabs.map(tab => byId(tab.getAttribute('aria-controls')))
  const copyPrompt = document.querySelector('.copy-prompt')
  function selectScene(index) {
    tabs.forEach((tab, i) => {
      const selected = i === index
      tab.setAttribute('aria-selected', String(selected))
      tab.tabIndex = selected ? 0 : -1
      panels[i].toggleAttribute('inert', !selected)
    })
    copyPrompt.querySelector('span').textContent = '复制提问'
  }
  tabs.forEach((tab, index) => {
    const panel = panels[index]
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-labelledby', tab.id)
    panel.tabIndex = 0
    tab.addEventListener('click', () => selectScene(index))
    tab.addEventListener('keydown', event => {
      const keys = {
        ArrowRight: index + 1, ArrowDown: index + 1,
        ArrowLeft: index - 1, ArrowUp: index - 1,
        Home: 0, End: tabs.length - 1,
      }
      if (!(event.key in keys)) return
      event.preventDefault()
      const next = (keys[event.key] + tabs.length) % tabs.length
      selectScene(next)
      tabs[next].focus()
    })
  })
  selectScene(0)
  picker.hidden = false

  const topics = document.querySelector('.topics')
  const filters = topics.querySelectorAll('button')
  const questions = document.querySelectorAll('.questions details')
  function filterQuestions(topic) {
    for (const button of filters) button.setAttribute('aria-pressed', String(button.dataset.topic === topic))
    for (const question of questions) question.hidden = question.dataset.topic !== topic
  }
  for (const button of filters) button.addEventListener('click', () => filterQuestions(button.dataset.topic))
  topics.hidden = false
  filterQuestions('setup')

  function reveal(id) {
    const target = byId(id)
    if (target?.matches('.questions details')) filterQuestions(target.dataset.topic)
    if (target?.matches('details')) target.open = true
    if (panels.includes(target)) selectScene(panels.indexOf(target))
  }
  for (const link of document.querySelectorAll('a[href^="#"]')) {
    link.addEventListener('click', event => {
      if (!event.defaultPrevented) reveal(link.dataset.scene || link.hash.slice(1))
    })
  }
  window.addEventListener('hashchange', () => reveal(location.hash.slice(1)))
  reveal(location.hash.slice(1))

  function bindCopy(copy, getSource) {
    const status = copy.querySelector('span')
    const original = status.textContent
    let reset
    copy.addEventListener('click', async () => {
      const source = getSource()
      try {
        await navigator.clipboard.writeText(source.textContent)
        status.textContent = '已复制'
      } catch {
        const range = document.createRange()
        range.selectNodeContents(source)
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
        status.textContent = '已选中，请手动复制'
      }
      clearTimeout(reset)
      reset = setTimeout(() => { status.textContent = original }, 2400)
    })
  }
  bindCopy(copyPrompt, () => document.querySelector('.scene:not([inert]) .prompt'))
  copyPrompt.hidden = false
  for (const details of document.querySelectorAll('.verify')) {
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.innerHTML = '<svg aria-hidden="true"><use href="#copy"/></svg><span aria-live="polite">复制校验值</span>'
    bindCopy(copy, () => details.querySelector('code'))
    details.append(copy)
  }
})()
