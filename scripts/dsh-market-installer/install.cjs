'use strict'

// Both launchers use the Node runtime included with the official Desktop application.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createHash, randomUUID } = require('node:crypto')
const { spawnSync } = require('node:child_process')

const name = 'dsh-enterprise-market'
const version = '0.6.1'
const digest = '920189b612db0002dca891bf1a264e6154dd4e64e941273efef36c6e2deabfdc'
const filename = name + '-' + version + '.tgz'
const loginName = '@wxg-prc-cpg/dsh-enterprise-login'
const loginVersion = '1.5.2'
const loginDigest = '8a130df4facedc2df7f8bc48e29de117798d177540c20ddffa790b8606b9a397'
const loginFile = 'wxg-prc-cpg-dsh-enterprise-login-' + loginVersion + '.tgz'
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))

function dshHome() {
  const value = process.env.DSH_HOME?.trim()
  if (!value) return path.join(os.homedir(), '.dsh')
  if (value === '~') return os.homedir()
  if (/^~[\\/]/.test(value)) return path.resolve(os.homedir(), value.slice(2))
  if (!path.isAbsolute(value)) throw Error('请将 DSH_HOME 设置为绝对路径，再重新运行。')
  return path.resolve(value)
}

function readArchive(filename, digest) {
  const local = path.join(__dirname, filename)
  const checkout = path.resolve(__dirname, '../../packages', filename)
  const file = fs.existsSync(local) ? local : checkout
  if (!fs.existsSync(file)) throw Error('缺少插件包。请完整解压 ZIP 后再安装。')
  const bytes = fs.readFileSync(file)
  if (sha256(bytes) !== digest) throw Error('插件包 SHA-256 校验失败。请从下载页重新获取安装包。')
  return bytes
}

function archive() { return readArchive(filename, digest) }

// The official CLI records a file: dependency. Keep it after the user deletes the ZIP.
function keepArchive(home, bytes, label = name, release = version, hash = digest) {
  const dir = path.join(home, 'enterprise-plugins')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const target = path.join(dir, label + '-' + release + '-' + hash.slice(0, 12) + '.tgz')
  if (!fs.existsSync(target)) {
    const temp = path.join(dir, randomUUID() + '.tmp')
    fs.writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 })
    try { fs.renameSync(temp, target) }
    finally { fs.rmSync(temp, { force: true }) }
  }
  if (!fs.lstatSync(target).isFile() || sha256(fs.readFileSync(target)) !== hash) {
    throw Error('本机保存的安装文件校验失败，请检查文件 ' + target)
  }
  return target
}

function installed(profile, manifest) {
  if (!Object.hasOwn(manifest.dependencies ?? {}, name)) return
  const dir = path.join(profile, 'node_modules', name)
  try {
    const pkg = readJson(path.join(dir, 'package.json'))
    if (pkg.name === name && pkg.dsh?.bundle?.patch && typeof pkg.version === 'string' && pkg.version &&
        fs.existsSync(path.join(dir, 'src/index.js')) && fs.existsSync(path.join(dir, 'client/client.js')) &&
        fs.existsSync(path.join(dir, 'cordis.patch.yml'))) return pkg.version
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
  }
}

function newer(current, release = version) {
  if (!current) return false
  const values = current.match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/)
  if (!values) throw Error('无法判断本机版本 ' + current + '，已停止以免覆盖。')
  const target = release.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const part = Number(values[i + 1])
    if (part !== target[i]) return part > target[i]
  }
  return false
}

function addPlugin(home, ...files) {
  const executable = process.execPath
  const windows = process.platform === 'win32'
  const resources = path.resolve(path.dirname(executable), windows ? 'resources' : '../Resources')
  const launcher = path.join(resources, 'runtime', 'cli', 'bin', windows ? 'dsh.cmd' : 'dsh')
  if (!fs.existsSync(launcher)) throw Error('官方客户端缺少插件命令行，请先更新 DeepSeek Harness。')
  const args = ['plugin', '--profile', 'desktop', 'add', ...files]
  // Mirror the official dsh.cmd without passing user-controlled paths through cmd.exe.
  const entry = path.join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
  const result = spawnSync(windows ? executable : launcher,
    windows ? ['--expose-internals', entry, ...args] : args, {
      cwd: home, env: { ...process.env, DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, windowsHide: true,
    })
  if (result.error) throw result.error
  if (result.status !== 0) {
    console.error([result.stdout, result.stderr].filter(Boolean).join('\n').trim().split(/\r?\n/).slice(-14).join('\n'))
    throw Error('官方客户端安装命令未完成，请检查网络及以上提示，再重新运行。')
  }
}

// Enable both on a fresh install. Respect an explicitly disabled login on upgrade.
function enableBundles(file, manifest, before, required) {
  const bundles = manifest.dsh?.profile?.bundles
  if (!Array.isArray(bundles)) throw Error('无法识别桌面插件列表，请打开客户端检查「插件 → 已安装」。')
  const missing = required.filter(id => !bundles.includes(id))
  if (!missing.length) return
  const backup = file + '.before-market-' + randomUUID() + '.bak'
  const temp = backup + '.tmp'
  bundles.push(...missing)
  fs.writeFileSync(backup, before, { flag: 'wx', mode: 0o600 })
  fs.writeFileSync(temp, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  try {
    if (!fs.readFileSync(file).equals(before)) throw Error('桌面配置已变化，请退出客户端后重试。')
    fs.renameSync(temp, file)
  } finally { fs.rmSync(temp, { force: true }) }
  console.log('已更新插件启用状态，原配置备份位于 ' + backup)
}

function installedLogin(profile, manifest) {
  if (!Object.hasOwn(manifest.dependencies ?? {}, loginName)) return
  const dir = path.join(profile, 'node_modules', loginName)
  const pkg = readJson(path.join(dir, 'package.json'))
  if (pkg.name !== loginName || !pkg.dsh?.bundle || !pkg.version) throw Error('无法识别已安装的登录插件。')
  return pkg.version
}

function install(home, bytes, add = addPlugin) {
  const profile = path.join(home, 'profiles', 'desktop')
  const file = path.join(profile, 'package.json')
  if (!fs.existsSync(file)) throw Error('请先打开一次官方 DeepSeek Harness 桌面客户端，完全退出后再双击安装。')
  if (!fs.lstatSync(file).isFile()) throw Error('桌面配置路径异常，已停止安装。')
  const initial = readJson(file)
  if (!Array.isArray(initial.dsh?.profile?.bundles)) throw Error('桌面配置不完整，请先在官方客户端完成初始化。')
  const current = installed(profile, initial)
  const keep = current === version || newer(current)
  const previousLogin = installedLogin(profile, initial)
  const keepLogin = previousLogin === loginVersion || newer(previousLogin, loginVersion)
  const enableLogin = !previousLogin || initial.dsh.profile.bundles.includes(loginName)
  const loginPayload = keepLogin ? null : readArchive(loginFile, loginDigest)
  const sources = []
  if (!keep) {
    sources.push(keepArchive(home, bytes))
    console.log(current ? '正在更新企业插件市场 ' + current + ' → ' + version : '正在安装企业插件市场 ' + version)
  }
  if (loginPayload) {
    sources.push(keepArchive(home, loginPayload, 'wxg-prc-cpg-dsh-enterprise-login', loginVersion, loginDigest))
    console.log(previousLogin ? '正在更新企业登录插件 ' + previousLogin + ' → ' + loginVersion : '正在安装企业登录插件 ' + loginVersion)
  }
  if (sources.length) add(home, ...sources)
  const before = fs.readFileSync(file)
  const manifest = JSON.parse(before.toString('utf8').replace(/^\uFEFF/, ''))
  const actual = installed(profile, manifest)
  if (!actual || actual !== (keep ? current : version)) throw Error('未能确认安装版本，请在「插件 → 已安装」中检查。')
  const actualLogin = installedLogin(profile, manifest)
  if (actualLogin !== (keepLogin ? previousLogin : loginVersion)) throw Error('企业登录插件安装未完成，请重新运行。')
  const required = enableLogin ? [name, loginName] : [name]
  enableBundles(file, manifest, before, required)
  const selected = readJson(file).dsh.profile.bundles
  if (!required.every(id => selected.includes(id))) throw Error('插件尚未启用，请在「插件 → 已安装」中检查。')
  console.log('\n企业插件市场 ' + actual + (keep ? ' 已安装，保留现有版本。' : ' 安装成功。'))
  console.log('企业登录插件 ' + actualLogin + (keepLogin ? ' 已安装，保留现有版本。' : ' 安装成功。'))
  if (!selected.includes(loginName)) console.log('企业登录插件仍处于停用状态。如需使用，请在「插件 → 已安装」中启用。')
  console.log('请重新打开 DeepSeek Harness。以后管理员发布域名变更后，完全退出并重启客户端即可同步。')
}

if (require.main === module) {
  try { install(dshHome(), archive()) }
  catch (error) { console.error('\n' + error.message); process.exitCode = 1 }
}
module.exports = { archive, install, newer, version, digest, filename, loginName, loginVersion, loginFile, dshHome }
