import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture, flush } from '../../test-utils/vueFixture'
import { SETTINGS_SECTION_MIN_ROLE } from '../../config/settingsAccess'
import type {
  KnowledgeBaseDefaultPermission,
  PermissionGroupInput,
} from '../../api/tenant/permission-groups'

test('1-screen department-by-KB matrix saves public defaults, department grants, and members cleanly', async t => {
  assert.equal(SETTINGS_SECTION_MIN_ROLE.permissions, 'admin')
  const group = {
    id: 'sales', name: 'Sales', member_ids: ['member'],
    knowledge_bases: [
      { knowledge_base_id: 'orders', permission: 'editor' as const },
      { knowledge_base_id: 'prices', permission: 'viewer' as const },
    ],
  }
  const overview = {
    policy: { isolation_enabled: true, explicit: true },
    groups: [group],
    knowledge_base_policies: [
      { knowledge_base_id: 'deals', default_permission: 'viewer' as const, member_grants: [] },
    ],
  }
  const save = t.mock.fn(async (_tenantId: number, _input: PermissionGroupInput, _id?: string) => {})
  const remove = t.mock.fn(async (_tenantId: number, _id: string) => {})
  const readOverview = t.mock.fn(async () => ({ data: overview }))
  const setPolicy = t.mock.fn(async (_tenantId: number, enabled: boolean) => ({
    data: { isolation_enabled: enabled, explicit: true },
  }))
  const setDefault = t.mock.fn(async (_tenantId: number, _kbId: string, _perm: KnowledgeBaseDefaultPermission) => {})

  const { vm, close } = fixture(t).component(new URL('./PermissionGroups.vue', import.meta.url), {
    'vue-i18n': { useI18n: () => ({ t: (key: string) => key }) },
    'tdesign-vue-next': { MessagePlugin: { success() {}, error: assert.fail } },
    '@/api/tenant/permission-groups': {
      getWorkspacePermissionOverview: readOverview,
      listPermissionGroups: async () => ({ data: [group] }),
      setWorkspacePermissionPolicy: setPolicy,
      setKnowledgeBaseDefaultPermission: setDefault,
      savePermissionGroup: save,
      deletePermissionGroup: remove,
    },
    '@/api/tenant/members': {
      fetchAllTenantMembers: async (tenantId: number) => {
        assert.equal(tenantId, 7)
        return [
          { user_id: 'member', username: 'Member', email: 'member@example.test', role: 'contributor', status: 'active' },
          { user_id: 'admin', username: 'Admin', email: 'admin@example.test', role: 'admin', status: 'active' },
        ]
      },
    },
    '@/api/knowledge-base': {
      listKnowledgeBases: async () => ({ data: [
        { id: 'orders', name: 'Orders' }, { id: 'prices', name: 'Prices' }, { id: 'deals', name: 'Deals' },
      ] }),
    },
  }, { tenantId: 7 })
  await flush()

  // Public row cell saves company-wide default permission immediately.
  assert.equal(vm.kbDefaultPermission('deals'), 'viewer')
  await vm.onPublicCellChange('deals', 'editor')
  assert.deepEqual(Array.from(setDefault.mock.calls[0]!.arguments), [7, 'deals', 'editor'])
  assert.equal(vm.kbDefaultPermission('deals'), 'editor')

  // Department × KB matrix cell updates only that cell and saves immediately.
  await vm.onGroupCellChange(vm.groups[0], 'prices', 'none')
  assert.deepEqual(JSON.parse(JSON.stringify(save.mock.calls[0]!.arguments)), [
    7,
    { name: 'Sales', member_ids: ['member'], knowledge_bases: [{ knowledge_base_id: 'orders', permission: 'editor' }] },
    'sales',
  ])

  // Editing department name/members via drawer preserves existing KB grants.
  vm.openEditor(vm.groups[0])
  assert.deepEqual(Array.from(vm.memberIds), ['member'])
  vm.name = '  Field sales  '
  await vm.save()
  assert.equal(vm.editorOpen, false)
  assert.deepEqual(JSON.parse(JSON.stringify(save.mock.calls[1]!.arguments)), [
    7,
    { name: 'Field sales', member_ids: ['member'], knowledge_bases: [{ knowledge_base_id: 'orders', permission: 'editor' }] },
    'sales',
  ])

  // Explicit isolation toggle works inline.
  await vm.toggleIsolation(false)
  assert.deepEqual(Array.from(setPolicy.mock.calls[0]!.arguments), [7, false])
  assert.equal(vm.policy.isolation_enabled, false)

  vm.deleting = vm.groups[0]
  await vm.remove()
  assert.deepEqual(Array.from(remove.mock.calls[0]!.arguments), [7, 'sales'])

  vm.openEditor()
  assert.equal(vm.name, '')
  await vm.save()
  assert.equal(save.mock.callCount(), 2)

  // Unmounting while a save is in flight skips post-unmount reload.
  let finishSave!: () => void
  save.mock.mockImplementation(async () => new Promise<void>(resolve => { finishSave = resolve }))
  vm.name = 'Operations'
  const readsBeforeSwitch = readOverview.mock.callCount()
  const pending = vm.save()
  close()
  finishSave()
  await pending
  assert.equal(readOverview.mock.callCount(), readsBeforeSwitch)
})
