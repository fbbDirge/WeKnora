'use strict'

// Run with the installed client's Electron runtime, under the employee's account.
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { install, archive, dshHome, loginName } = require('./install.cjs')

async function main() {
  const home = dshHome()
  const profile = path.join(home, 'profiles', 'desktop')
  const payload = archive()
  const manifest = path.join(profile, 'package.json')
  if (!fs.existsSync(manifest)) {
    const resources = path.resolve(path.dirname(process.execPath),
      process.platform === 'win32' ? 'resources' : '../Resources')
    const app = path.join(resources, 'app.asar')
    const packages = path.join(app, 'dsh/node_modules/@deepseek-ai')
    const boot = await import(pathToFileURL(path.join(packages, 'dsh-app-boot/lib/index.js')))
    const catalog = path.join(packages, 'dsh-official-bundles/lib/index.js')
    const { PROFILE_TEMPLATES } = fs.existsSync(catalog) ? await import(pathToFileURL(catalog)) : boot
    const bundles = [...PROFILE_TEMPLATES.web.bundles]
    const {version} = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8'))
    // 0.4 split the desktop host out of the web template.
    if (!/^0\.[0-2]\./.test(version) && !bundles.includes('@deepseek-ai/dsh-desktop-host')) {
      bundles.push('@deepseek-ai/dsh-desktop-host')
    }
    fs.mkdirSync(profile, { recursive: true, mode: 0o700 })
    if (fs.existsSync(path.join(profile,'lock'))) throw Error('请完全退出 DSH 后重新安装。')
    await boot.initProfile(profile, bundles)
  }

  install(home, payload)
  const state = JSON.parse(fs.readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''))
  for (const name of [loginName, 'dsh-enterprise-market']) {
    const root = path.join(profile,'node_modules',name)
    const pkg = JSON.parse(fs.readFileSync(path.join(root,'package.json'), 'utf8'))
    for (const entry of [pkg.main, pkg.dsh.bundle.patch, pkg.exports['./client']]) {
      if (!fs.statSync(path.join(root, entry)).isFile()) throw Error('插件文件不完整，请重新安装。')
    }
  }
}
main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
