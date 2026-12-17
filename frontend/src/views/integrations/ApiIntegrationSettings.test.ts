import assert from 'node:assert/strict'
import test from 'node:test'
import type { CreateTenantAPIKeyPayload, UpdateTenantAPIKeyPayload } from '../../api/tenant'
import * as capabilities from '../../config/apiKeyCapabilities'
import { fixture, flush } from '../../test-utils/vueFixture'

test('workspace keys bind to active members and legacy keys require an explicit assignment', async t => {
  const legacy = { id: 12, name: 'Reports', full_access: true, api_key: 'legacy' }
  const create = t.mock.fn(async (_tenant: number, _input: CreateTenantAPIKeyPayload) =>
    ({ success: true, data: { api_key: 'new-key' } }))
  const update = t.mock.fn(async (_tenant: number, _id: number, _input: UpdateTenantAPIKeyPayload) =>
    ({ success: true, data: legacy }))
  const errors: string[] = []
  const f = fixture(t)
  Object.assign(f.window, { __WEKNORA_API_BASE__: 'https://example.test' })
  const { vm } = f.component(new URL('./ApiIntegrationSettings.vue', import.meta.url), {
    'vue-i18n': { useI18n: () => ({ t: (key: string) => key }) },
    'tdesign-vue-next': { MessagePlugin: { success() {}, error: (message: string) => errors.push(message) } },
    '@/utils/clipboard': {}, '@/utils/api-base': {}, '@/utils/docsUrl': {}, '@/api/agent': {},
    '@/config/apiKeyCapabilities': capabilities,
    '@/stores/auth': { useAuthStore: () => ({ effectiveTenantId: 7, user: { id: 'owner' } }) },
    '@/stores/chatResources': { useChatResourcesStore: () => ({
      ensureKnowledgeBases() {}, ensureAgents() {}, rawKnowledgeBases: [], agents: [],
    }) },
    '@/api/tenant/members': { fetchAllTenantMembers: async (tenant: number) => {
      assert.equal(tenant, 7)
      return [
        { user_id: 'owner', username: 'Owner', role: 'owner', status: 'active' },
        { user_id: 'editor', username: 'Editor', email: 'editor@example.test', role: 'contributor', status: 'active' },
        { user_id: 'former', username: 'Former', role: 'viewer', status: 'suspended' },
      ]
    } },
    '@/api/tenant': {
      listTenantAPIKeys: async () => ({ success: true, data: [legacy] }),
      getAPIPrincipalConfig: async () => ({ success: true, data: { mode: 'tenant' } }),
      createTenantAPIKey: create, updateTenantAPIKey: update,
    },
  })
  await flush()
  assert.equal(vm.error, '')
  assert.deepEqual(Array.from(vm.memberOptions, (member: { value: string }) => member.value), ['owner', 'editor'])
  assert.equal(vm.apiKey, '')
  assert.equal(vm.formatBoundMember(legacy), 'integrations.api.apiKeyUnbound')

  vm.openCreateAPIKeyDialog()
  assert.equal(vm.apiKeyForm.bound_user_id, 'owner')
  vm.apiKeyForm.name = 'Editor access'
  vm.apiKeyForm.bound_user_id = 'editor'
  vm.apiKeyForm.knowledge_base_ids = ['sales']
  await vm.createScopedAPIKey()
  const [tenant, payload] = create.mock.calls[0]!.arguments
  assert.equal(tenant, 7)
  assert.equal(payload.bound_user_id, 'editor')
  assert.deepEqual(Array.from(payload.knowledge_base_ids!), ['sales'])

  vm.openEditAPIKeyScope(legacy)
  assert.equal(vm.editingAPIKeyForm.bound_user_id, '')
  await vm.saveAPIKeyConfiguration()
  vm.editingAPIKeyForm.bound_user_id = 'former'
  await vm.saveAPIKeyConfiguration()
  assert.equal(update.mock.callCount(), 0)
  assert.deepEqual(errors, ['integrations.api.apiKeySelectMember', 'integrations.api.apiKeySelectMember'])

  vm.editingAPIKeyForm.bound_user_id = 'editor'
  await vm.saveAPIKeyConfiguration()
  const [updatedTenant, keyId, saved] = update.mock.calls[0]!.arguments
  assert.equal(updatedTenant, 7)
  assert.equal(keyId, legacy.id)
  assert.equal(saved.bound_user_id, 'editor')
  assert.equal(saved.full_access, true)
  const boundKey = { ...legacy, bound_user_id: 'editor' }
  assert.equal(vm.formatBoundMember(boundKey), 'Editor (editor@example.test)')
  vm.openEditAPIKeyScope(boundKey)
  assert.equal(vm.editingAPIKeyForm.bound_user_id, 'editor')
})
