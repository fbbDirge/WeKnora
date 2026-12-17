import { createRequire } from 'node:module'
const { build } = createRequire(import.meta.url)('esbuild')
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
await build({
  absWorkingDir: root,
  entryPoints: ['client-src/index.jsx'],
  outfile: 'client/client.js',
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'cjs',
  jsx: 'transform',
  external: ['react'],
  loader: { '.css': 'text' },
  banner: { js: 'window.__ModuleLoader__.load({ id: "@wxg-prc-cpg/dsh-weknora", factory: (require) => { var module = { exports: {} }; var exports = module.exports;' },
  footer: { js: 'return module.exports; } });' },
})
