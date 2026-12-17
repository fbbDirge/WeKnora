/** Read a bounded regular file through the filesystem of the executing DSH session. */
import { posix, win32 } from 'node:path'
import type { ToolRunContext, ToolServices } from './harness.ts'

export async function readWorkspaceUpload(
  ctx: ToolServices, exec: ToolRunContext, filePath: string, maxBytes: number,
): Promise<{ blob: Blob; filename: string }> {
  const parts = filePath.split(/[\\/]/)
  if (win32.isAbsolute(filePath) || posix.isAbsolute(filePath) || /^[a-z]:/i.test(filePath)
    || parts.includes('..') || parts[0] === '~' || filePath.includes('\0')) {
    throw new Error('file_path must be relative to the current DSH workspace.')
  }
  const filename = parts.at(-1)
  if (!filename || filename === '.') throw new Error('file_path must identify a regular file in the current DSH workspace.')
  const { agent, signal } = exec
  const directory = agent?.ctx?.get?.('workingDirectory') ?? ctx.get?.('workingDirectory')
  const fs = agent?.ctx?.get?.('fs') ?? ctx.get?.('fs')
  if (!agent || !directory || !fs) throw new Error('Workspace uploads require an active DSH session with workingDirectory and fs services.')
  const cwd = await directory.ensure(agent, signal)
  if (!cwd || !(win32.isAbsolute(cwd) || posix.isAbsolute(cwd))) throw new Error('The DSH session has no absolute workspace directory.')
  if (/^(?:[a-z]:|\\\\)/i.test(cwd) && filePath.includes(':')) {
    throw new Error('file_path must refer to a regular workspace file, without a Windows stream name.')
  }
  const options = { cwd, signal }
  const root = await fs.resolve(cwd, { signal })
  const segments = parts.filter(part => part !== '' && part !== '.')
  const relative = segments.join('/')
  let prefix = ''
  for (const segment of segments) {
    prefix = prefix ? `${prefix}/${segment}` : segment
    const entry = await fs.lstat(prefix, options, signal)
    if (!entry) throw new Error(`Workspace file does not exist: ${filePath}`)
    if (entry.type === 'symlink') throw new Error('file_path cannot traverse a symbolic link.')
  }
  const target = await fs.resolve(relative, options)
  if (!fs.contains(root, target)) throw new Error('file_path resolves outside the current DSH workspace.')
  const before = await fs.stat(target, signal)
  if (before?.type !== 'file') throw new Error('file_path must identify a regular file.')
  if (before.size !== undefined && before.size > maxBytes) throw new Error(`File exceeds the ${maxBytes}-byte upload limit.`)
  const bytes = await fs.readBytes(target, signal, maxBytes)
  if (bytes.byteLength > maxBytes) throw new Error(`File exceeds the ${maxBytes}-byte upload limit.`)
  const current = await fs.resolve(relative, options)
  if (!fs.contains(root, current) || !fs.contains(target, current) || (await fs.stat(current, signal))?.version !== before.version) {
    throw new Error('The workspace file changed while it was being read. Retry the upload with the intended file.')
  }
  signal.throwIfAborted()
  return { blob: new Blob([new Uint8Array(bytes)]), filename }
}
