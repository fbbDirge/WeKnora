import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { fixture, flush } from '../../test-utils/vueFixture'
import * as sourceFields from '../../api/tenant/dsh-source'
import type { DSHRegistration } from '../../api/system/dsh-connections'

const blank: DSHRegistration = { revision: 0, connection: null, mapping_count: 0 }
const existing = {
  ...sourceFields.newDSHConnection(), issuer: 'https://id.example', audience: 'https://kb.example/api/v1',
  enterprise_code: 'corp', public_key_pem: '-----BEGIN PUBLIC KEY-----\nAA==\n-----END PUBLIC KEY-----',
}

async function mountRegistration(t: TestContext) {
  const read = t.mock.fn(async (_id: number) => ({ data: blank }))
  const write = t.mock.fn(async (_id: number, revision: number, connection: sourceFields.DSHConnection) =>
    ({ data: { revision: revision + 1, connection, mapping_count: 0 } }))
  const success = t.mock.fn()
  const { vm } = fixture(t).component(new URL('./DSHRegistrations.vue', import.meta.url), {
    'vue-i18n': { useI18n: () => ({ t: (key: string) => key }) },
    'tdesign-vue-next': { MessagePlugin: { success } },
    '@/api/tenant/dsh-source': sourceFields,
    '@/api/system/dsh-connections': {
      findDSHWorkspaces: async () => ({ data: [{ id: 11, name: 'A' }, { id: 22, name: 'B' }] }),
      getDSHRegistration: read, saveDSHRegistration: write,
    },
  })
  await flush()
  return { vm, read, write, success }
}

test('central registration saves the issuer in the selected workspace only', async t => {
  const { vm, write, read } = await mountRegistration(t)
  assert.equal(read.mock.callCount(), 0)
  vm.selectWorkspace(22)
  await flush()
  vm.openEditor()
  assert.equal(vm.draft.enabled, false)
  vm.draft = { ...existing }
  vm.selectWorkspace(11)
  await vm.save()
  assert.deepEqual(Array.from(write.mock.calls[0]!.arguments), [22, 0, existing])
  assert.equal(vm.editing, false)
  assert.equal(vm.registration.revision, 1)
})

test('slow requests for the previous workspace cannot populate the selected workspace', async t => {
  const { vm, read } = await mountRegistration(t)
  let resolve!: (value: { data: DSHRegistration }) => void
  read.mock.mockImplementationOnce(() => new Promise(ready => { resolve = ready }))
  vm.selectWorkspace(11)
  vm.selectWorkspace(22)
  await flush()
  resolve({ data: { revision: 5, connection: existing, mapping_count: 3 } })
  await flush()
  assert.equal(vm.workspace.id, 22)
  assert.equal(vm.registration.revision, 0)
})

test('replacement of an identity namespace with mappings needs confirmation and conflicts require a refresh', async t => {
  const { vm, read, write } = await mountRegistration(t)
  read.mock.mockImplementation(async () => ({ data: { revision: 7, connection: existing, mapping_count: 1 } }))
  vm.selectWorkspace(11)
  await flush()
  vm.openEditor()
  vm.draft.enterprise_code = 'replacement'
  await vm.save()
  assert.equal(write.mock.callCount(), 0)
  vm.confirmClear = true
  write.mock.mockImplementationOnce(async () => { throw { status: 409, message: 'revision changed' } })
  await vm.save()
  assert.equal(write.mock.calls[0]?.arguments[1], 7)
  assert.equal(vm.editing, true)
  assert.equal(vm.conflict, true)
  await vm.save()
  assert.equal(write.mock.callCount(), 1)
  await vm.load()
  assert.equal(vm.editing, false)
})
