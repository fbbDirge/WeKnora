/** Resolve an uploaded chat file from the calling DSH session. */
interface FileRef {
  attachmentId: string
  name: string
  bytes: number
}

interface UserMessage {
  role: string
  source?: { kind: string }
  content: readonly { type: string; attachment?: FileRef }[]
}

interface SessionReader {
  deriveMessages(): readonly UserMessage[]
}

interface AttachmentReader {
  readFileStream(ref: FileRef, signal: AbortSignal): AsyncIterable<Uint8Array>
}

function isSessionReader(value: unknown): value is SessionReader {
  return typeof value === 'object' && value !== null && 'deriveMessages' in value && typeof value.deriveMessages === 'function'
}

function isAttachmentReader(value: unknown): value is AttachmentReader {
  return typeof value === 'object' && value !== null && 'readFileStream' in value && typeof value.readFileStream === 'function'
}

/** Use the latest user message containing this name, keeping the storage id out of tool arguments. */
function findAttachment(agent: unknown, filename: string): FileRef {
  if (typeof agent !== 'object' || agent === null || !('session' in agent) || !isSessionReader(agent.session)) {
    throw new Error('Chat attachments require an active DSH session. Use file_path for a workspace file.')
  }
  const messages = agent.session.deriveMessages()
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message?.role !== 'user' || message.source?.kind !== 'user') continue
    let match: FileRef | undefined
    for (const block of message.content) {
      if (block.type !== 'file' || block.attachment?.name !== filename) continue
      if (match && block.attachment.attachmentId !== match.attachmentId) {
        throw new Error('This message has different files with that name. Attach the intended file in a separate message.')
      }
      match = block.attachment
    }
    if (match) return match
  }
  throw new Error(`No file attachment named "${filename}" was found in this conversation. Attach it or use file_path.`)
}

export async function readUploadAttachment(
  ctx: { attachments?: unknown }, exec: { signal: AbortSignal; agent?: unknown }, filename: string, maxBytes: number,
): Promise<{ blob: Blob; filename: string }> {
  exec.signal.throwIfAborted()
  const ref = findAttachment(exec.agent, filename)
  if (!Number.isSafeInteger(ref.bytes) || ref.bytes < 0) throw new Error('Invalid attachment size.')
  if (ref.bytes > maxBytes) throw new Error(`Attachment exceeds maxUploadBytes (${maxBytes} bytes).`)
  if (!isAttachmentReader(ctx.attachments)) {
    throw new Error('This DSH attachment store cannot read file attachments. Use file_path for a workspace file.')
  }

  const parts: Uint8Array<ArrayBuffer>[] = []
  let bytes = 0
  for await (const chunk of ctx.attachments.readFileStream(ref, exec.signal)) {
    exec.signal.throwIfAborted()
    bytes += chunk.byteLength
    if (bytes > ref.bytes) throw new Error('Attachment size differs from the file recorded in the conversation.')
    parts.push(Uint8Array.from(chunk))
  }
  exec.signal.throwIfAborted()
  if (bytes !== ref.bytes) throw new Error('Attachment was incomplete.')
  return { blob: new Blob(parts), filename: ref.name }
}
