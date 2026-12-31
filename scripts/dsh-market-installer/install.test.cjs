'use strict'
const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { archive, filename, install, newer, version, loginName, loginVersion, loginFile } = require('./install.cjs')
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
  const commitPlugin = (id, release, source, selected) => {
    const dir = path.join(profile, 'node_modules', id)
    for (const item of [id === loginName ? 'runtime/index.js' : 'src/index.js', 'cordis.patch.yml', 'client/client.js']) {
      fs.mkdirSync(path.dirname(path.join(dir, item)), { recursive: true })
      fs.writeFileSync(path.join(dir, item), '')
    }
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      name: id, version: release, dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    state.dependencies[id] = source
    if (selected && !state.dsh.profile.bundles.includes(id)) state.dsh.profile.bundles.push(id)
    write()
  }
  const commit = commitPlugin.bind(null, name)
  const commitLogin = commitPlugin.bind(null, loginName)
  if (oldVersion) commit(oldVersion, 'file:old.tgz', enabled)
  else write()
  return { home, read, commit, commitLogin, file, profile }
}

test('new installs and upgrades add both plugins once and retain archives and profile data', t => {
  for (const previous of [undefined, '0.4.5', '0.6.0']) {
    const h = fixture(t, previous, !!previous)
    if (previous === '0.6.0') h.commitLogin('1.5.0', 'file:login.tgz', true)
    let writes = 0
    const add = (home, source, login) => {
      writes++
      assert.equal(home, h.home)
      assert.equal(path.dirname(source), path.join(h.home, 'enterprise-plugins'))
      assert.equal(path.dirname(login), path.dirname(source))
      assert.deepEqual(fs.readFileSync(source), archive())
      assert.deepEqual(fs.readFileSync(login), fs.readFileSync(path.resolve(__dirname, '../../packages', loginFile)))
      h.commit(version, 'file:' + source, !!previous)
      h.commitLogin(loginVersion, 'file:' + login, !!previous)
    }
    install(h.home, archive(), add)
    install(h.home, archive(), add)
    assert.equal(writes, 1)
    assert.deepEqual(h.read().dsh.profile.bundles, ['other', name, loginName])
    assert.equal(h.read().dependencies.other, '1.0.0')
    assert.deepEqual(h.read().other, { keep: true })
  }
})

test('disabled selection is backed up and only the market is re-enabled', t => {
  const h = fixture(t, version)
  h.commitLogin(loginVersion, 'file:login.tgz', false)
  const previous = fs.readFileSync(h.file)
  install(h.home, archive(), () => assert.fail('unexpected reinstall'))
  const backup = fs.readdirSync(h.profile).find(f => f.endsWith('.bak'))
  assert.deepEqual(fs.readFileSync(path.join(h.profile, backup)), previous)
  assert.deepEqual(h.read().dsh.profile.bundles, ['other', name])
})

test('does not downgrade or overwrite a newer installation', t => {
  const h = fixture(t, '0.10.0', true)
  h.commitLogin('1.6.0', 'file:login.tgz', true)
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
  fs.writeFileSync(path.join(folder, loginFile), 'corrupt')
  assert.throws(() => require(path.join(folder, 'install.cjs')).install(h.home, archive(), assert.fail), /SHA-256/)
  assert.equal(fs.existsSync(path.join(h.home, 'enterprise-plugins')), false)
})

test('missing desktop and incomplete CLI result are never reported as success', t => {
  const h = fixture(t)
  assert.throws(() => install(h.home, archive(), () => {}), /未能确认/)
  assert.throws(() => install(h.home, archive(), () => h.commit(version, 'file:market.tgz', false)), /登录插件安装未完成/)
  assert.deepEqual(h.read().dsh.profile.bundles, ['other'])
  assert.throws(() => install(path.join(h.home, 'other'), archive(), () => assert.fail()), /先打开一次/)
})

test('an up-to-date market only needs a missing or older login plugin', t => {
  for (const current of [undefined, '1.4.1', '1.5.0', '1.5.1', loginVersion, '1.6.0']) {
    const h = fixture(t, version, true)
    if (current) h.commitLogin(current, 'file:login.tgz', true)
    let calls = 0
    const add = (home, ...items) => {
      assert.equal(items.length, 1)
      assert.ok(path.basename(items[0]).includes('enterprise-login-' + loginVersion + '-'))
      assert.equal(home, h.home)
      h.commitLogin(loginVersion, 'file:' + items[0], true)
      calls++
    }
    install(h.home, archive(), add)
    install(h.home, archive(), add)
    assert.equal(calls, [loginVersion, '1.6.0'].includes(current) ? 0 : 1)
    assert.ok(h.read().dsh.profile.bundles.includes(loginName))
  }
})

test('installs the market without downgrading an existing login plugin', t => {
  const h = fixture(t)
  h.commitLogin('1.6.0', 'file:newer.tgz', true)
  install(h.home, archive(), (home, ...items) => {
    assert.equal(items.length, 1)
    assert.deepEqual(fs.readFileSync(items[0]), archive())
    h.commit(version, 'file:' + items[0], true)
  })
  assert.equal(h.read().dependencies[loginName], 'file:newer.tgz')
  assert.deepEqual(h.read().dsh.profile.bundles, ['other', loginName, name])
})
