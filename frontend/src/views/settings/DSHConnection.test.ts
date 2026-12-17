import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { fixture, flush } from '../../test-utils/vueFixture'
import type { DSHConnection, DSHConnectionState, DSHMemberMapping } from '../../api/tenant/dsh-connection'
import * as sourceFields from '../../api/tenant/dsh-source'

const source: DSHConnection = {
  issuer: 'https://id.example.test', audience: 'https://kb.example.test/api/v1', enterprise_code: 'acme',
  app_code: 'DSH', public_key_pem: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n-----END PUBLIC KEY-----', enabled: true,
}
const members = [
  { user_id: 'one', username: 'One', email: 'one@example.test', status: 'active' },
  { user_id: 'two', username: 'Two', email: 'two@example.test', status: 'active' },
  { user_id: 'former', username: 'Former', email: 'former@example.test', status: 'suspended' },
]

async function mountPanel(t: TestContext, connection: DSHConnection | null = source) {
  const original: DSHConnectionState = {
    connection, revision: connection ? 4 : 0, mappings: connection ? [{ user_id: 'one', subject: 'emp-1' }] : [],
  }
  const read = t.mock.fn(async () => ({ data: original }))
  const saveSource = t.mock.fn(async (_tenantId: number, rev: number, connection: DSHConnection) => (
    { data: { ...original, connection, revision: rev + 1 } }
  ))
  const saveMappings = t.mock.fn(async (_tenantId: number, rev: number, mappings: DSHMemberMapping[]) => (
    { data: { ...original, mappings, revision: rev + 1 } }
  ))
  const setActivation = t.mock.fn(async (_tenantId: number, rev: number, enabled: boolean) => (
    { data: { ...original, connection: { ...source, owner_activation_allowed: true, enabled }, revision: rev + 1 } }
  ))
  const previewSync = t.mock.fn(async () => ({
    data: {
      revision: original.revision,
      enterprise_code: 'acme',
      app_code: 'DSH',
      items: [
        { subject: 'emp-1', user_id_num: 1, account: 'one@example.test', name: 'One', enterprise_role: 'admin', enabled: true, status: 'already_bound', target_email: 'one@example.test', matched_user_id: 'one', matched_username: 'One' },
        { subject: 'emp-2', user_id_num: 2, account: 'two@example.test', name: 'Two', enterprise_role: 'employee', enabled: true, status: 'bind_existing_member', target_email: 'two@example.test', matched_user_id: 'two', matched_username: 'Two' },
        { subject: 'emp-3', user_id_num: 3, account: 'three@example.test', name: 'Three', enterprise_role: 'employee', enabled: true, status: 'create_and_bind', target_email: 'three@example.test' },
      ],
      summary: { total: 3, already_bound: 1, bind_existing_member: 1, add_existing_user: 0, create_and_bind: 1, disabled: 0 },
    },
  }))
  const applySync = t.mock.fn(async (_tenantId: number, payload: { revision: number }) => ({
    data: {
      state: {
        ...original,
        revision: payload.revision + 1,
        mappings: [
          { user_id: 'one', subject: 'emp-1' },
          { user_id: 'two', subject: 'emp-2' },
          { user_id: 'three', subject: 'emp-3' },
        ],
      },
      created_users: 1,
      added_members: 1,
      bound_mappings: 2,
      skipped: 0,
    },
  }))
  const exportRoster = t.mock.fn(async () => ({
    data: {
      revision: original.revision,
      enterprise_code: 'acme',
      app_code: 'DSH',
      departments: ['产品部', '设计部'],
      members: [
        { user_id: 'one', account: 'one@example.test', name: 'One', email: 'one@example.test', role: 'owner', department: '产品部', departments: ['产品部'], dsh_subject: 'emp-1' },
        { user_id: 'two', account: 'two@example.test', name: 'Two', email: 'two@example.test', role: 'contributor', department: '设计部', departments: ['设计部'] },
      ],
    },
  }))
  const push = t.mock.fn(async (_tenantId: number, payload: { revision: number }) => ({
    data: {
      state: {
        ...original,
        revision: payload.revision + 1,
        mappings: [
          { user_id: 'one', subject: 'emp-1' },
          { user_id: 'two', subject: 'emp-2' },
        ],
      },
      created_in_dsh: 1,
      matched_in_dsh: 1,
      bound_mappings: 1,
      synced_departments: 2,
      items: [
        { weknora_user_id: 'one', dsh_subject: 'emp-1', dsh_user_id: 1, account: 'one@example.test', name: 'One', role: 'admin', department: '产品部', action: 'matched' },
        { weknora_user_id: 'two', dsh_subject: 'emp-2', dsh_user_id: 2, account: 'two@example.test', name: 'Two', role: 'employee', department: '设计部', action: 'created', initial_password: 'InitPassword1234' },
      ],
    },
  }))
  const success = t.mock.fn()
  const f = fixture(t).component(new URL('./DSHConnection.vue', import.meta.url), {
    'vue-i18n': { useI18n: () => ({ t: (key: string) => key }) },
    'tdesign-vue-next': { MessagePlugin: { success } },
    '@/api/tenant/dsh-source': sourceFields,
    '@/api/tenant/dsh-connection': {
      getDSHConnection: read,
      saveDSHConnection: saveSource,
      saveDSHMappings: saveMappings,
      setDSHActivation: setActivation,
      previewDSHSync: previewSync,
      applyDSHSync: applySync,
      exportDSHWorkspaceRoster: exportRoster,
      pushToDSH: push,
    },
    '@/api/tenant/members': { fetchAllTenantMembers: async () => members },
  }, { tenantId: 7 })
  await flush()
  return { ...f, read, saveSource, saveMappings, setActivation, previewSync, applySync, exportRoster, push, success }
}

test('a workspace owner activates and pauses an existing connection with legacy delegation disabled', async t => {
  const { vm, setActivation, saveSource } = await mountPanel(t, { ...source, enabled: false, owner_activation_allowed: false })
  await vm.toggleActivation()
  assert.deepEqual(Array.from(setActivation.mock.calls[0].arguments), [7, 4, true])
  assert.equal(vm.state.connection.enabled, true)
  await vm.toggleActivation()
  assert.deepEqual(Array.from(setActivation.mock.calls[1].arguments), [7, 5, false])
  assert.equal(vm.state.connection.enabled, false)
  assert.equal(vm.draft.get('one'), 'emp-1')
  assert.equal(saveSource.mock.callCount(), 0)
})

test('activation keeps pending member edits and uses the refreshed revision after a conflict', async t => {
  const { vm, setActivation, read } = await mountPanel(t)
  vm.setSubject('one', 'pending')
  await vm.toggleActivation()
  assert.equal(setActivation.mock.callCount(), 0)
  assert.equal(vm.draft.get('one'), 'pending')
  vm.resetMappings()
  setActivation.mock.mockImplementation(async () => { throw { status: 409, message: 'changed' } })
  await vm.toggleActivation()
  assert.ok(vm.activationError)
  assert.equal(vm.state.connection.enabled, true)
  read.mock.mockImplementation(async () => ({ data: { connection: source, revision: 8, mappings: [] } }))
  await vm.load()
  assert.equal(vm.activationError, '')
  await vm.toggleActivation()
  assert.deepEqual(Array.from(setActivation.mock.calls[1].arguments), [7, 8, false])
})

test('a workspace owner configures and edits a connection from an empty workspace', async t => {
  const { vm, setActivation, saveSource } = await mountPanel(t, null)
  await vm.toggleActivation()
  assert.equal(setActivation.mock.callCount(), 0)
  vm.openSource()
  assert.equal(vm.sourceOpen, true)
  assert.equal(vm.sourceDraft.enabled, false)
  Object.assign(vm.sourceDraft, source, { enabled: false })
  await vm.saveSource()
  assert.deepEqual(Array.from(saveSource.mock.calls[0].arguments),
    [7, 0, { ...source, enabled: false, owner_activation_allowed: true }])
  vm.openSource()
  vm.sourceDraft.audience = 'https://kb2.example/api/v1'
  await vm.saveSource()
  assert.equal(saveSource.mock.calls[1].arguments[1], 1)
  assert.equal(vm.state.connection.audience, 'https://kb2.example/api/v1')
})

test('an owner can batch map existing members, including by email, and clear one mapping', async t => {
  const { vm, saveMappings } = await mountPanel(t)
  vm.openImport()
  vm.importText = 'emp-2\tTWO@example.test'
  vm.applyImport()
  assert.equal(vm.importOpen, false)
  assert.equal(vm.draft.get('one'), 'emp-1')
  assert.equal(vm.draft.get('two'), 'emp-2')
  vm.setSubject('one', '')
  await vm.saveMappings()
  assert.deepEqual(JSON.parse(JSON.stringify(saveMappings.mock.calls[0]?.arguments)), [7, 4, [{ user_id: 'two', subject: 'emp-2' }]])
  assert.equal(vm.mappingsDirty, false)
  assert.equal(vm.state.revision, 5)
})

test('import rejects ambiguous or duplicate employee links and never partially modifies the page', async t => {
  const { vm, saveMappings } = await mountPanel(t)
  for (const text of [
    'emp-2,two\nemp-3,absent', 'emp-2,two\nemp-3,two', 'emp-2,former', 'emp-1,two', 'emp-2,two,extra',
  ]) {
    vm.openImport()
    vm.importText = text
    vm.applyImport()
    assert.ok(vm.importError)
    assert.equal(vm.draft.size, 1)
    assert.equal(vm.draft.get('one'), 'emp-1')
    assert.equal(vm.draft.has('two'), false)
  }
  vm.setSubject('two', ' emp-1 ')
  await vm.saveMappings()
  assert.equal(vm.mappingError, 'dshConnection.duplicate')
  assert.equal(saveMappings.mock.callCount(), 0)
})

test('editing the trust identity with mapped members requires confirming removal, while key rotation preserves mappings', async t => {
  const { vm, saveSource } = await mountPanel(t)
  vm.openSource()
  vm.sourceDraft.enterprise_code = 'another-enterprise'
  assert.equal(vm.clearsMappings, true)
  await vm.saveSource()
  assert.equal(saveSource.mock.callCount(), 0)
  vm.confirmClear = true
  await vm.saveSource()
  assert.equal(saveSource.mock.callCount(), 1)
  assert.equal(saveSource.mock.calls[0]?.arguments[1], 4)
  vm.openSource()
  vm.sourceDraft.public_key_pem = source.public_key_pem.replace('AAAAAA', 'AAAABA')
  assert.equal(vm.clearsMappings, false)
  await vm.saveSource()
  assert.equal(saveSource.mock.calls[1]?.arguments[1], 5)
})

test('the trust form prevents uploading a private key', async t => {
  const { vm, saveSource } = await mountPanel(t)
  vm.openSource()
  vm.sourceDraft.public_key_pem = source.public_key_pem.replaceAll('PUBLIC KEY', 'PRIVATE KEY')
  assert.equal(vm.sourceValid, false)
  await vm.saveSource()
  assert.equal(saveSource.mock.callCount(), 0)
})

test('a stale save preserves the draft until the administrator chooses to reload', async t => {
  const { vm, saveMappings, read } = await mountPanel(t)
  saveMappings.mock.mockImplementation(async () => { throw { status: 409, message: 'changed' } })
  vm.setSubject('one', 'new')
  await vm.saveMappings()
  assert.equal(vm.conflict, true)
  assert.equal(vm.draft.get('one'), 'new')
  assert.equal(vm.state.revision, 4)
  read.mock.mockImplementation(async () => ({ data: { connection: source, revision: 8, mappings: [] } }))
  await vm.load()
  assert.equal(vm.draft.size, 0)
  assert.equal(vm.conflict, false)
  assert.equal(vm.state.revision, 8)
})

test('switching workspaces while saving does not update the replacement panel', async t => {
  const { vm, close, saveMappings, success } = await mountPanel(t)
  let finish!: () => void
  saveMappings.mock.mockImplementation(async () => {
    await new Promise<void>(resolve => { finish = resolve })
    return { data: { connection: source, revision: 9, mappings: [] } }
  })
  vm.setSubject('one', 'updated')
  const pending = vm.saveMappings()
  close()
  finish()
  await pending
  assert.equal(vm.state.revision, 4)
  assert.equal(success.mock.callCount(), 0)
})

test('workspace owner previews and syncs DSH employees with automatic matching and account creation', async t => {
  const { vm, previewSync, applySync, success } = await mountPanel(t)
  vm.openSync()
  assert.equal(vm.syncOpen, true)
  vm.syncAccount = 'boss@acme.test'
  vm.syncPassword = 'admin-password'
  await vm.fetchSyncPreview()
  assert.equal(previewSync.mock.callCount(), 1)
  assert.equal(vm.selectedSyncItems.length, 2)
  assert.equal(vm.syncSelected.has('emp-1'), false)
  assert.equal(vm.syncSelected.has('emp-2'), true)
  assert.equal(vm.syncSelected.has('emp-3'), true)

  await vm.confirmSync()
  assert.equal(applySync.mock.callCount(), 1)
  assert.equal(vm.syncOpen, false)
  assert.equal(vm.state.revision, 5)
  assert.equal(vm.draft.get('two'), 'emp-2')
  assert.equal(vm.draft.get('three'), 'emp-3')
  assert.equal(success.mock.callCount(), 1)
})

test('workspace owner exports roster and pushes WeKnora members + departments to DSH with automatic binding', async t => {
  const { vm, exportRoster, push, success } = await mountPanel(t)
  await vm.openPush()
  assert.equal(vm.pushOpen, true)
  assert.equal(exportRoster.mock.callCount(), 1)
  assert.equal(vm.pushSelected.size, 2)
  assert.ok(vm.pushExportJson.includes('设计部'))

  vm.pushAccount = 'boss@acme.test'
  vm.pushPassword = 'admin-password'
  await vm.confirmPush()
  assert.equal(push.mock.callCount(), 1)
  assert.equal(vm.pushResult.created_in_dsh, 1)
  assert.equal(vm.pushCreatedCredentials.length, 1)
  assert.equal(vm.state.revision, 5)
  assert.equal(vm.draft.get('two'), 'emp-2')
  assert.equal(success.mock.callCount(), 1)
})
