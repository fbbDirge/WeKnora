'use strict'
const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { archive, filename, install, newer, version } = require('./install.cjs')
const name = 'dsh-enterprise-market'

function fixture(t, oldVersion, enabled = false) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'DSH 安装 & 目录 '))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const profile = path.join(home, 'profiles/desktop')
  fs.mkdirSync(profile, { recursive: true })
  const file = path.join(profile, 'package.json')
  const state = { dependencies: { other: '1.0.0' }, dsh: { profile: { bundles: ['other'] } }, other: { keep: true } }
  const write = () => fs.writeFileSync(file, JSON.stringify(state))
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'))
  const commit = (release, source, selected) => {
    const dir = path.join(profile, 'node_modules', name)
    for (const item of ['src/index.js', 'cordis.patch.yml', 'client/client.js']) {
      fs.mkdirSync(path.dirname(path.join(dir, item)), { recursive: true })
      fs.writeFileSync(path.join(dir, item), '')
    }
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      name, version: release, dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    state.dependencies[name] = source
    if (selected && !state.dsh.profile.bundles.includes(name)) state.dsh.profile.bundles.push(name)
    write()
  }
  if (oldVersion) commit(oldVersion, 'file:old.tgz', enabled)
  else write()
  return { home, read, commit, file, profile }
}

test('new installs and upgrades retain a persistent archive and existing profile data', t => {
  for (const previous of [undefined, '0.4.5']) {
    const h = fixture(t, previous, !!previous)
    let writes = 0
    const add = (home, source) => {
      writes++
      assert.equal(home, h.home)
      assert.equal(path.dirname(source), path.join(h.home, 'enterprise-plugins'))
      assert.deepEqual(fs.readFileSync(source), archive())
      h.commit(version, 'file:' + source, true)
    }
    install(h.home, archive(), add)
    install(h.home, archive(), add)
    assert.equal(writes, 1)
    assert.deepEqual(h.read().dsh.profile.bundles, ['other', name])
    assert.equal(h.read().dependencies.other, '1.0.0')
    assert.deepEqual(h.read().other, { keep: true })
  }
})

test('disabled selection is backed up and only the market is re-enabled', t => {
  const h = fixture(t, version)
  const previous = fs.readFileSync(h.file)
  install(h.home, archive(), () => assert.fail('unexpected reinstall'))
  const backup = fs.readdirSync(h.profile).find(f => f.endsWith('.bak'))
  assert.deepEqual(fs.readFileSync(path.join(h.profile, backup)), previous)
  assert.deepEqual(h.read().dsh.profile.bundles, ['other', name])
})

test('does not downgrade or overwrite a newer installation', t => {
  const h = fixture(t, '0.10.0', true)
  const previous = fs.readFileSync(h.file)
  assert.ok(newer('0.10.0'))
  install(h.home, archive(), () => assert.fail('unexpected downgrade'))
  assert.deepEqual(fs.readFileSync(h.file), previous)
})

test('a damaged package is refused before running the installer', t => {
  const h = fixture(t)
  const folder = path.join(h.home, 'dsh-market-installer')
  fs.mkdirSync(folder)
  fs.copyFileSync(path.join(__dirname, 'install.cjs'), path.join(folder, 'install.cjs'))
  fs.writeFileSync(path.join(folder, filename), 'corrupt')
  assert.throws(() => require(path.join(folder, 'install.cjs')).archive(), /SHA-256/)
})

test('missing desktop and incomplete CLI result are never reported as success', t => {
  const h = fixture(t)
  assert.throws(() => install(h.home, archive(), () => {}), /未能确认/)
  assert.deepEqual(h.read().dsh.profile.bundles, ['other'])
  assert.throws(() => install(path.join(h.home, 'other'), archive(), () => assert.fail()), /先打开一次/)
})

test('a separate installed login plugin is upgraded exactly once without adding it to market-only profiles', t => {
  const { loginName, loginVersion } = require('./install.cjs')
  for (const current of ['1.4.1', '1.5.0', '1.6.0']) {
    const h = fixture(t, version, true)
    const dir = path.join(h.profile, 'node_modules', loginName)
    fs.mkdirSync(dir, {recursive:true})
    const setLogin = release => fs.writeFileSync(path.join(dir,'package.json'),
      JSON.stringify({name:loginName,version:release,dsh:{bundle:{patch:'./cordis.patch.yml'}}}))
    const pkg = h.read()
    pkg.dependencies[loginName] = 'file:login.tgz'
    pkg.dsh.profile.bundles.push(loginName)
    fs.writeFileSync(h.file, JSON.stringify(pkg))
    setLogin(current)
    let calls = 0
    const add = (home, ...items) => {
      assert.equal(items.length,1)
      assert.ok(path.basename(items[0]).includes('enterprise-login-' + loginVersion + '-'))
      assert.equal(home,h.home)
      setLogin(loginVersion)
      calls++
    }
    install(h.home,archive(),add)
    install(h.home,archive(),add)
    assert.equal(calls, current==='1.4.1'?1:0)
    assert.ok(h.read().dsh.profile.bundles.includes(loginName))
  }
})
