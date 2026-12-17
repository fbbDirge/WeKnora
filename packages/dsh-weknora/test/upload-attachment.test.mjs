import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readUploadAttachment } from '../dist/upload-attachment.js'

const filename = '说明.pdf'
const ref = { name: filename, attachmentId: 'digest-1', bytes: 3 }
const message = (...files) => ({
  role: 'user', source: { kind: 'user' }, content: files.map(attachment => ({ type: 'file', attachment })),
})
const execFor = messages => ({
  signal: new AbortController().signal, agent: { session: { deriveMessages: () => messages } },
})

test('reads the original bytes of the latest user attachment with the requested name', async () => {
  const exec = execFor([
    message({ ...ref, attachmentId: 'older' }), message(ref),
    { ...message({ ...ref, attachmentId: 'generated' }), source: { kind: 'plugin' } },
    { ...message({ ...ref, attachmentId: 'unattributed' }), source: undefined },
  ])
  const bytes = Uint8Array.of(0, 255, 32)
  const ctx = { attachments: { async *readFileStream(stored, signal) {
    assert.equal(stored, ref)
    assert.equal(signal, exec.signal)
    yield bytes
  } } }
  const result = await readUploadAttachment(ctx, exec, filename, 3)
  assert.equal(result.filename, filename)
  assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()), bytes)
})

test('only accepts user-attached files from this session and rejects conflicting names', async () => {
  const ctx = { attachments: { readFileStream: () => assert.fail('unexpected storage access') } }
  await assert.rejects(readUploadAttachment(ctx, execFor([]), ref.attachmentId, 3), /No file attachment/)
  await assert.rejects(readUploadAttachment(ctx, execFor([{ ...message(ref), role: 'tool' }]), filename, 3), /No file attachment/)
  await assert.rejects(readUploadAttachment(ctx, execFor([message(ref, { ...ref, attachmentId: 'different' })]), filename, 3), /different files/)
  await assert.rejects(readUploadAttachment(ctx, execFor([message(ref)]), filename, 2), /maxUploadBytes/)
})

test('does not return a Blob after cancellation or an incomplete or inconsistent read', async () => {
  for (const size of [2, 4]) {
    const ctx = { attachments: { async *readFileStream() { yield new Uint8Array(size) } } }
    await assert.rejects(readUploadAttachment(ctx, execFor([message(ref)]), filename, 3), /incomplete|size differs/)
  }
  const controller = new AbortController()
  const ctx = { attachments: { async *readFileStream() {
    yield Uint8Array.of(0)
    controller.abort()
    yield Uint8Array.of(1, 2)
  } } }
  await assert.rejects(readUploadAttachment(ctx, { ...execFor([message(ref)]), signal: controller.signal }, filename, 3), { name: 'AbortError' })
})
