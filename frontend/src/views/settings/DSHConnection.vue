<template>
  <section class="dsh-settings">
    <t-loading v-if="loading" size="small" :text="t('common.loading')" />
    <t-alert v-else-if="loadError" theme="error" :message="loadError">
      <template #operation><t-button variant="text" @click="load">{{ t('common.retry') }}</t-button></template>
    </t-alert>
    <template v-else-if="state">
      <div class="section-row">
        <div>
          <h3>{{ t('dshConnection.source') }}</h3>
          <template v-if="state.connection">
            <p>{{ state.connection.enterprise_code }} · {{ state.connection.app_code }} · {{ state.connection.issuer }}</p>
            <p>{{ t('dshConnection.audience') }} · {{ state.connection.audience }}</p>
          </template>
          <p v-else>{{ t('dshConnection.setupHelp') }}</p>
        </div>
        <t-tag v-if="state.connection" :theme="state.connection.enabled ? 'success' : 'default'">
          {{ state.connection.enabled ? t('common.on') : t('common.off') }}
        </t-tag>
        <t-button variant="outline" :disabled="saving || mappingsDirty" @click="openSource">
          {{ t('dshConnection.configure') }}
        </t-button>
        <t-button v-if="state.connection"
          :theme="state.connection.enabled ? 'default' : 'primary'" :disabled="saving || mappingsDirty" @click="toggleActivation">
          {{ state.connection.enabled ? t('dshConnection.pause') : t('dshConnection.activate') }}
        </t-button>
      </div>
      <t-alert v-if="activationError" theme="error" :message="activationError">
        <template #operation><t-button variant="text" @click="load">{{ t('common.refresh') }}</t-button></template>
      </t-alert>

      <template v-if="state.connection">
        <div class="section-row">
          <div>
            <h3>{{ t('dshConnection.members') }}</h3>
            <p>{{ t('dshConnection.memberHelp') }}</p>
          </div>
          <t-button theme="primary" variant="outline" :disabled="saving || mappingsDirty" @click="openSync">
            {{ t('dshConnection.syncFromDSH') }}
          </t-button>
          <t-button variant="outline" :disabled="saving || mappingsDirty" @click="openPush">
            {{ t('dshConnection.pushToDSH') }}
          </t-button>
          <t-button variant="outline" :disabled="saving" @click="openImport">{{ t('dshConnection.import') }}</t-button>
        </div>

        <t-input v-model="query" clearable :placeholder="t('tenantMember.searchPlaceholder')" :aria-label="t('tenantMember.searchPlaceholder')">
          <template #prefix-icon><t-icon name="search" /></template>
        </t-input>
        <table class="mapping-table">
          <thead><tr><th scope="col">{{ t('tenantMember.columns.member') }}</th><th scope="col">{{ t('dshConnection.employeeId') }}</th></tr></thead>
          <tbody>
            <tr v-for="row in pageRows" :key="row.user_id">
              <td>{{ row.username || row.email || row.user_id }}<small v-if="row.username && row.email">{{ row.email }}</small></td>
              <td>
                <t-input v-if="row.status === 'active'" :model-value="draft.get(row.user_id) || ''"
                  :aria-label="t('dshConnection.memberField', { member: row.email || row.user_id })"
                  :disabled="saving" clearable @update:model-value="setSubject(row.user_id, $event)" />
                <div v-else class="removed-row">
                  <span>{{ draft.get(row.user_id) }}</span>
                  <t-button size="small" variant="text" :disabled="saving" @click="setSubject(row.user_id, '')">{{ t('common.remove') }}</t-button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
        <t-empty v-if="!rows.length" :description="t('common.noResult')" />
        <t-pagination v-if="rows.length > pageSize" v-model="page" :page-size="pageSize" :total="rows.length"
          size="small" :show-page-size="false" :show-jumper="false" />

        <t-alert v-if="mappingError" theme="error" :message="mappingError">
          <template v-if="conflict" #operation>
            <t-button variant="text" @click="load">{{ t('common.refresh') }}</t-button>
          </template>
        </t-alert>
        <div class="actions">
          <t-button v-if="mappingsDirty" variant="text" :disabled="saving" @click="resetMappings">{{ t('common.cancel') }}</t-button>
          <t-button theme="primary" :disabled="!mappingsDirty" :loading="saving" @click="saveMappings">{{ t('dshConnection.saveMembers') }}</t-button>
        </div>
      </template>
    </template>

    <SettingDrawer v-model:visible="sourceOpen" :title="t('dshConnection.source')" icon="secured"
      :confirm-loading="saving" :cancel-disabled="saving" :confirm-disabled="!sourceValid || (clearsMappings && !confirmClear)"
      @confirm="saveSource">
      <DSHSourceFields v-model="sourceDraft" :disabled="saving" />
      <t-checkbox v-if="clearsMappings" v-model="confirmClear" :disabled="saving">{{ t('dshConnection.confirmClear', { count: state?.mappings.length }) }}</t-checkbox>
      <t-alert v-if="sourceError" theme="error" :message="sourceError">
        <template v-if="conflict" #operation><t-button variant="text" @click="load">{{ t('common.refresh') }}</t-button></template>
      </t-alert>
    </SettingDrawer>

    <SettingDrawer v-model:visible="importOpen" :title="t('dshConnection.import')" icon="usergroup"
      :description="t('dshConnection.importHelp')" :confirm-text="t('dshConnection.applyImport')"
      :confirm-disabled="!importText.trim()" @confirm="applyImport">
      <t-textarea v-model="importText" :aria-label="t('dshConnection.import')" :autosize="{ minRows: 8, maxRows: 20 }" />
      <t-alert v-if="importError" theme="error" :message="importError" />
    </SettingDrawer>

    <SettingDrawer
      v-model:visible="syncOpen"
      :title="t('dshConnection.syncTitle')"
      icon="usergroup"
      :description="t('dshConnection.syncDesc')"
      :confirm-text="syncConfirmText"
      :confirm-loading="syncApplying"
      :cancel-disabled="syncApplying || syncLoading"
      :confirm-disabled="!canConfirmSync || syncLoading"
      @confirm="confirmSync"
    >
      <div class="sync-drawer">
        <t-radio-group v-model="syncMode" variant="default-filled" :disabled="syncLoading || syncApplying" @change="resetSyncPreview">
          <t-radio-button value="remote">{{ t('dshConnection.syncModeRemote') }}</t-radio-button>
          <t-radio-button value="json">{{ t('dshConnection.syncModeJson') }}</t-radio-button>
        </t-radio-group>

        <template v-if="syncMode === 'remote'">
          <div class="sync-source-hint" v-if="state?.connection">
            {{ state.connection.enterprise_code }} · {{ state.connection.app_code }} · {{ state.connection.issuer }}
          </div>
          <div class="sync-field-grid">
            <div class="sync-field">
              <label>{{ t('dshConnection.syncAdminAccount') }}</label>
              <t-input
                v-model="syncAccount"
                :placeholder="t('dshConnection.syncAdminAccountPlaceholder')"
                :disabled="syncLoading || syncApplying"
              />
            </div>
            <div class="sync-field">
              <label>{{ t('dshConnection.syncAdminPassword') }}</label>
              <t-input
                v-model="syncPassword"
                type="password"
                :placeholder="t('dshConnection.syncAdminPasswordPlaceholder')"
                :disabled="syncLoading || syncApplying"
                @enter="fetchSyncPreview"
              />
            </div>
          </div>
          <div>
            <t-button
              theme="primary"
              variant="outline"
              :loading="syncLoading"
              :disabled="syncApplying || !syncAccount.trim() || !syncPassword"
              @click="fetchSyncPreview"
            >
              {{ t('dshConnection.syncFetchBtn') }}
            </t-button>
          </div>
        </template>

        <template v-else>
          <div class="sync-field">
            <label>{{ t('dshConnection.syncJsonLabel') }}</label>
            <t-textarea
              v-model="syncJsonText"
              :placeholder="t('dshConnection.syncJsonPlaceholder')"
              :disabled="syncLoading || syncApplying"
              :autosize="{ minRows: 5, maxRows: 10 }"
            />
          </div>
          <div>
            <t-button
              theme="primary"
              variant="outline"
              :loading="syncLoading"
              :disabled="syncApplying || !syncJsonText.trim()"
              @click="fetchSyncPreview"
            >
              {{ t('dshConnection.syncParseBtn') }}
            </t-button>
          </div>
        </template>

        <t-alert v-if="syncError" theme="error" :message="syncError" />

        <template v-if="syncPreview">
          <div class="sync-summary">
            <t-tag variant="light">{{ t('dshConnection.syncStatTotal', { count: syncPreview.summary.total }) }}</t-tag>
            <t-tag v-if="syncPreview.summary.bind_existing_member" theme="success" variant="light">
              {{ t('dshConnection.syncStatMatch', { count: syncPreview.summary.bind_existing_member }) }}
            </t-tag>
            <t-tag v-if="syncPreview.summary.add_existing_user" theme="primary" variant="light">
              {{ t('dshConnection.syncStatAdd', { count: syncPreview.summary.add_existing_user }) }}
            </t-tag>
            <t-tag v-if="syncPreview.summary.create_and_bind" theme="primary" variant="light">
              {{ t('dshConnection.syncStatCreate', { count: syncPreview.summary.create_and_bind }) }}
            </t-tag>
            <t-tag v-if="syncPreview.summary.already_bound" variant="light">
              {{ t('dshConnection.syncStatBound', { count: syncPreview.summary.already_bound }) }}
            </t-tag>
            <t-tag v-if="syncPreviewDepartments.length" theme="warning" variant="light">
              {{ t('dshConnection.syncStatDepartments', { count: syncPreviewDepartments.length }) }}
            </t-tag>
          </div>

          <div class="sync-options">
            <div class="sync-field">
              <label>{{ t('dshConnection.syncDefaultRole') }}</label>
              <t-select v-model="syncDefaultRole" :disabled="syncApplying">
                <t-option value="contributor" :label="t('dshConnection.syncRoleContributor')" />
                <t-option value="viewer" :label="t('dshConnection.syncRoleViewer')" />
                <t-option value="admin" :label="t('dshConnection.syncRoleAdmin')" />
              </t-select>
            </div>
            <t-checkbox v-model="syncMapAdmin" :disabled="syncApplying">
              {{ t('dshConnection.syncMapAdminRole') }}
            </t-checkbox>
            <t-checkbox v-if="syncPreviewDepartments.length" v-model="syncDepartments" :disabled="syncApplying">
              {{ t('dshConnection.syncDepartmentsOption', { count: syncPreviewDepartments.length }) }}
            </t-checkbox>
          </div>

          <div class="sync-toolbar">
            <span>{{ t('dshConnection.syncSelectedCount', { count: selectedSyncItems.length }) }}</span>
            <div class="sync-toolbar-actions">
              <t-button size="small" variant="text" :disabled="syncApplying || !actionableSyncItems.length" @click="selectAllSyncable">
                {{ t('dshConnection.syncSelectAll') }}
              </t-button>
              <t-button size="small" variant="text" :disabled="syncApplying || !syncSelected.size" @click="clearSyncSelection">
                {{ t('dshConnection.syncClearSelection') }}
              </t-button>
            </div>
          </div>

          <div class="sync-list">
            <div
              v-for="item in syncPreview.items"
              :key="item.subject"
              class="sync-row"
              :class="{ 'is-disabled': !isSyncActionable(item.status) }"
            >
              <t-checkbox
                :checked="syncSelected.has(item.subject)"
                :disabled="syncApplying || !isSyncActionable(item.status)"
                @change="toggleSyncItem(item.subject, $event)"
              />
              <div class="sync-row-main">
                <div class="sync-row-title">
                  <strong>{{ item.name }}</strong>
                  <span class="sync-mono">#{{ item.subject }}</span>
                  <t-tag v-if="item.enterprise_role === 'admin'" size="small" theme="primary" variant="light">
                    {{ t('dshConnection.syncEnterpriseAdmin') }}
                  </t-tag>
                  <t-tag v-if="item.department" size="small" variant="light">
                    {{ item.department }}
                  </t-tag>
                </div>
                <small>{{ item.account }}</small>
              </div>
              <div class="sync-row-status">
                <t-tag v-if="item.status === 'already_bound'" size="small" variant="light">
                  {{ t('dshConnection.syncStatusBound', { member: item.matched_username || item.matched_email || item.matched_user_id }) }}
                </t-tag>
                <t-tag v-else-if="item.status === 'bind_existing_member'" size="small" theme="success" variant="light">
                  {{ t('dshConnection.syncStatusMatch', { member: item.matched_username || item.matched_email }) }}
                </t-tag>
                <t-tag v-else-if="item.status === 'add_existing_user'" size="small" theme="primary" variant="light">
                  {{ t('dshConnection.syncStatusAddUser', { member: item.matched_username || item.matched_email }) }}
                </t-tag>
                <t-tag v-else-if="item.status === 'create_and_bind'" size="small" theme="primary" variant="light">
                  {{ t('dshConnection.syncStatusCreate') }}
                </t-tag>
                <t-tag v-else size="small" theme="warning" variant="light">
                  {{ t('dshConnection.syncStatusSkipped') }}
                </t-tag>
              </div>
            </div>
            <t-empty v-if="!syncPreview.items.length" :description="t('common.noResult')" />
          </div>
        </template>
      </div>
    </SettingDrawer>

    <SettingDrawer
      v-model:visible="pushOpen"
      :title="t('dshConnection.pushTitle')"
      icon="usergroup"
      :description="t('dshConnection.pushDesc')"
      :confirm-text="pushMode === 'json' || pushResult ? t('common.close') : t('dshConnection.pushApplyBtn', { count: pushSelected.size })"
      :confirm-loading="pushApplying"
      :cancel-disabled="pushApplying || pushLoading"
      :confirm-disabled="pushMode === 'online' && !pushResult && (!canConfirmPush || pushLoading)"
      @confirm="confirmPush"
    >
      <div class="sync-drawer">
        <t-radio-group v-model="pushMode" variant="default-filled" :disabled="pushLoading || pushApplying">
          <t-radio-button value="online">{{ t('dshConnection.pushModeOnline') }}</t-radio-button>
          <t-radio-button value="json">{{ t('dshConnection.pushModeJson') }}</t-radio-button>
        </t-radio-group>

        <t-loading v-if="pushLoading" size="small" :text="t('common.loading')" />
        <t-alert v-else-if="pushError" theme="error" :message="pushError" />

        <template v-if="!pushLoading && pushRoster">
          <template v-if="pushMode === 'online'">
            <template v-if="!pushResult">
              <div class="sync-source-hint" v-if="state?.connection">
                {{ state.connection.enterprise_code }} · {{ state.connection.app_code }} · {{ state.connection.issuer }}
              </div>
              <div class="sync-field-grid">
                <div class="sync-field">
                  <label>{{ t('dshConnection.syncAdminAccount') }}</label>
                  <t-input
                    v-model="pushAccount"
                    :placeholder="t('dshConnection.syncAdminAccountPlaceholder')"
                    :disabled="pushApplying"
                  />
                </div>
                <div class="sync-field">
                  <label>{{ t('dshConnection.syncAdminPassword') }}</label>
                  <t-input
                    v-model="pushPassword"
                    type="password"
                    :placeholder="t('dshConnection.syncAdminPasswordPlaceholder')"
                    :disabled="pushApplying"
                  />
                </div>
              </div>
              <div class="sync-field">
                <label>{{ t('dshConnection.pushDefaultPassword') }}</label>
                <t-input
                  v-model="pushDefaultPassword"
                  type="password"
                  :placeholder="t('dshConnection.pushDefaultPasswordPlaceholder')"
                  :disabled="pushApplying"
                />
              </div>
              <div class="sync-options">
                <t-checkbox v-model="pushMapAdmin" :disabled="pushApplying">
                  {{ t('dshConnection.pushMapAdminRole') }}
                </t-checkbox>
                <t-checkbox v-if="pushRoster.departments.length" v-model="pushSyncDepts" :disabled="pushApplying">
                  {{ t('dshConnection.pushSyncDeptsOption', { count: pushRoster.departments.length }) }}
                </t-checkbox>
              </div>
              <div class="sync-toolbar">
                <span>{{ t('dshConnection.pushSelectedCount', { count: pushSelected.size, total: pushRoster.members.length }) }}</span>
                <div class="sync-toolbar-actions">
                  <t-button size="small" variant="text" :disabled="pushApplying" @click="selectAllPushMembers">
                    {{ t('dshConnection.syncSelectAll') }}
                  </t-button>
                  <t-button size="small" variant="text" :disabled="pushApplying || !pushSelected.size" @click="clearPushSelection">
                    {{ t('dshConnection.syncClearSelection') }}
                  </t-button>
                </div>
              </div>
              <div class="sync-list">
                <div v-for="m in pushRoster.members" :key="m.user_id" class="sync-row">
                  <t-checkbox
                    :checked="pushSelected.has(m.user_id)"
                    :disabled="pushApplying"
                    @change="togglePushMember(m.user_id, $event)"
                  />
                  <div class="sync-row-main">
                    <div class="sync-row-title">
                      <strong>{{ m.name }}</strong>
                      <t-tag v-if="m.department" size="small" variant="light">{{ m.department }}</t-tag>
                      <t-tag v-if="m.role === 'owner' || m.role === 'admin'" size="small" theme="primary" variant="light">
                        {{ t(`tenantMember.role.${m.role}`) }}
                      </t-tag>
                    </div>
                    <small>{{ m.account }}</small>
                  </div>
                  <div class="sync-row-status">
                    <t-tag v-if="m.dsh_subject" size="small" variant="light">
                      #{{ m.dsh_subject }}
                    </t-tag>
                    <t-tag v-else size="small" theme="primary" variant="light">
                      {{ t('dshConnection.pushUnboundTag') }}
                    </t-tag>
                  </div>
                </div>
                <t-empty v-if="!pushRoster.members.length" :description="t('common.noResult')" />
              </div>
            </template>

            <template v-else>
              <t-alert
                theme="success"
                :message="t('dshConnection.pushSuccessSummary', {
                  created: pushResult.created_in_dsh,
                  matched: pushResult.matched_in_dsh,
                  bound: pushResult.bound_mappings,
                  departments: pushResult.synced_departments,
                })"
              />
              <div v-if="pushCreatedCredentials.length" class="push-cred-actions">
                <t-button theme="primary" variant="outline" size="small" @click="copyPushCredentials">
                  {{ t('dshConnection.pushCopyCredentials', { count: pushCreatedCredentials.length }) }}
                </t-button>
              </div>
              <div class="sync-list">
                <div v-for="item in pushResult.items" :key="item.dsh_subject" class="sync-row">
                  <div class="sync-row-main">
                    <div class="sync-row-title">
                      <strong>{{ item.name }}</strong>
                      <span class="sync-mono">#{{ item.dsh_user_id }}</span>
                      <t-tag v-if="item.department" size="small" variant="light">{{ item.department }}</t-tag>
                    </div>
                    <small>{{ item.account }}</small>
                  </div>
                  <div class="sync-row-status">
                    <t-tag v-if="item.initial_password" size="small" theme="warning" variant="light" class="sync-mono">
                      {{ item.initial_password }}
                    </t-tag>
                    <t-tag size="small" :theme="item.action === 'created' ? 'success' : 'primary'" variant="light">
                      {{ item.action === 'created' ? t('dshConnection.pushActionCreated') : t('dshConnection.pushActionMatched') }}
                    </t-tag>
                  </div>
                </div>
              </div>
            </template>
          </template>

          <template v-else>
            <div class="sync-field">
              <label>{{ t('dshConnection.pushJsonLabel') }}</label>
              <t-textarea
                :model-value="pushExportJson"
                readonly
                :autosize="{ minRows: 8, maxRows: 14 }"
              />
            </div>
            <div>
              <t-button theme="primary" variant="outline" @click="copyExportJson">
                {{ t('dshConnection.pushCopyJsonBtn') }}
              </t-button>
            </div>
          </template>
        </template>
      </div>
    </SettingDrawer>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { MessagePlugin } from 'tdesign-vue-next'
import SettingDrawer from '@/components/settings/SettingDrawer.vue'
import DSHSourceFields from './components/DSHSourceFields.vue'
import { changesDSHIdentity, newDSHConnection, normalizeDSHConnection, validDSHConnection } from '@/api/tenant/dsh-source'
import { fetchAllTenantMembers, type TenantMember } from '@/api/tenant/members'
import {
  applyDSHSync,
  exportDSHWorkspaceRoster,
  getDSHConnection,
  previewDSHSync,
  pushToDSH,
  saveDSHConnection,
  saveDSHMappings,
  setDSHActivation,
  type DSHConnectionState,
  type DSHExportRoster,
  type DSHPushResult,
  type DSHSyncEmployeeInput,
  type DSHSyncItemStatus,
  type DSHSyncPreviewResult,
} from '@/api/tenant/dsh-connection'

const props = defineProps<{ tenantId: number }>()
const { t } = useI18n()
const state = ref<DSHConnectionState>()
const roster = ref<TenantMember[]>([])
const draft = ref(new Map<string, string>())
const query = ref('')
const page = ref(1)
const pageSize = 20
const loading = ref(true)
const saving = ref(false)
const conflict = ref(false)
const loadError = ref('')
const mappingError = ref('')
const activationError = ref('')
const sourceError = ref('')
const sourceOpen = ref(false)
const importOpen = ref(false)
const confirmClear = ref(false)
const importText = ref('')
const importError = ref('')
const sourceDraft = ref(newDSHConnection())

// Sync drawer state
const syncOpen = ref(false)
const syncMode = ref<'remote' | 'json'>('remote')
const syncAccount = ref('')
const syncPassword = ref('')
const syncJsonText = ref('')
const syncLoading = ref(false)
const syncApplying = ref(false)
const syncError = ref('')
const syncPreview = ref<DSHSyncPreviewResult | null>(null)
const syncSelected = ref(new Set<string>())
const syncDefaultRole = ref<'viewer' | 'contributor' | 'admin'>('contributor')
const syncMapAdmin = ref(true)
const syncDepartments = ref(true)

// Push/Export to DSH drawer state
const pushOpen = ref(false)
const pushMode = ref<'online' | 'json'>('online')
const pushLoading = ref(false)
const pushApplying = ref(false)
const pushError = ref('')
const pushRoster = ref<DSHExportRoster | null>(null)
const pushSelected = ref(new Set<string>())
const pushAccount = ref('')
const pushPassword = ref('')
const pushDefaultPassword = ref('')
const pushMapAdmin = ref(true)
const pushSyncDepts = ref(true)
const pushResult = ref<DSHPushResult | null>(null)

let active = true

const mappingsDirty = computed(() => {
  const original = state.value?.mappings ?? []
  return draft.value.size !== original.length || original.some(row => draft.value.get(row.user_id) !== row.subject)
})
const rows = computed(() => {
  const byId = new Map<string, Pick<TenantMember, 'user_id' | 'username' | 'email' | 'status'>>()
  for (const row of roster.value) {
    if (row.status === 'active' || draft.value.has(row.user_id)) byId.set(row.user_id, row)
  }
  for (const id of draft.value.keys()) {
    if (!byId.has(id)) byId.set(id, { user_id: id, username: '', email: '', status: 'suspended' })
  }
  const term = query.value.trim().toLowerCase()
  return [...byId.values()].filter(row => [row.username, row.email, row.user_id, draft.value.get(row.user_id)]
    .some(value => value?.toLowerCase().includes(term)))
})
const pageRows = computed(() => rows.value.slice((page.value - 1) * pageSize, page.value * pageSize))
watch(query, () => { page.value = 1 })
watch(() => rows.value.length, total => { page.value = Math.min(page.value, Math.max(1, Math.ceil(total / pageSize))) })
const clearsMappings = computed(() => {
  const connection = state.value?.connection
  if (!connection || !state.value?.mappings.length) return false
  return changesDSHIdentity(connection, sourceDraft.value)
})
const sourceValid = computed(() => validDSHConnection(sourceDraft.value))

function isSyncActionable(status: DSHSyncItemStatus) {
  return status === 'bind_existing_member' || status === 'add_existing_user' || status === 'create_and_bind'
}

const actionableSyncItems = computed(() =>
  (syncPreview.value?.items ?? []).filter(item => isSyncActionable(item.status)),
)
const selectedSyncItems = computed(() =>
  actionableSyncItems.value.filter(item => syncSelected.value.has(item.subject)),
)
const syncPreviewDepartments = computed(() => syncPreview.value?.departments ?? [])
const canConfirmSync = computed(() =>
  selectedSyncItems.value.length > 0 || (syncDepartments.value && syncPreviewDepartments.value.length > 0),
)
const syncConfirmText = computed(() => {
  if (selectedSyncItems.value.length) {
    return t('dshConnection.syncApplyBtnCount', { count: selectedSyncItems.value.length })
  }
  if (syncDepartments.value && syncPreviewDepartments.value.length) {
    return t('dshConnection.syncApplyDeptsBtn', { count: syncPreviewDepartments.value.length })
  }
  return t('dshConnection.syncApplyBtn')
})
const canConfirmPush = computed(() =>
  Boolean(pushAccount.value.trim() && pushPassword.value) &&
  (pushSelected.value.size > 0 || (pushSyncDepts.value && (pushRoster.value?.departments.length ?? 0) > 0)),
)
const pushCreatedCredentials = computed(() =>
  (pushResult.value?.items ?? []).filter(item => item.action === 'created' && item.initial_password),
)
const pushExportJson = computed(() => {
  if (!pushRoster.value) return ''
  return JSON.stringify({
    departments: pushRoster.value.departments,
    members: pushRoster.value.members,
  }, null, 2)
})

function message(error: unknown) {
  if (typeof error === 'object' && error && 'message' in error && typeof error.message === 'string' && error.message) return error.message
  return t('common.operationFailed')
}

function resetMappings() {
  draft.value = new Map(state.value?.mappings.map(row => [row.user_id, row.subject]))
  mappingError.value = ''
}

function replaceState(result: DSHConnectionState) {
  state.value = result
  activationError.value = ''
  conflict.value = false
  resetMappings()
  sourceOpen.value = false
  importOpen.value = false
}

async function load() {
  loading.value = true
  loadError.value = ''
  sourceOpen.value = false
  try {
    const [response, members] = await Promise.all([getDSHConnection(props.tenantId), fetchAllTenantMembers(props.tenantId)])
    if (active) {
      roster.value = members
      replaceState(response.data)
    }
  } catch (error) {
    if (active) loadError.value = message(error)
  } finally {
    if (active) loading.value = false
  }
}

function openSource() {
  if (!state.value || mappingsDirty.value || saving.value) return
  sourceDraft.value = state.value?.connection ? normalizeDSHConnection(state.value.connection) : newDSHConnection()
  sourceError.value = ''
  confirmClear.value = false
  sourceOpen.value = true
}

function setSubject(userId: string, subject: string) {
  if (saving.value) return
  if (subject) draft.value.set(userId, subject)
  else draft.value.delete(userId)
  mappingError.value = ''
}

function saveError(error: unknown) {
  if (typeof error === 'object' && error && 'status' in error && error.status === 409) {
    conflict.value = true
    return t('dshConnection.conflict', { detail: message(error) })
  }
  return message(error)
}

async function saveSource() {
  if (!sourceOpen.value || saving.value || !state.value || !sourceValid.value || (clearsMappings.value && !confirmClear.value)) return
  saving.value = true
  sourceError.value = ''
  try {
    const response = await saveDSHConnection(props.tenantId, state.value.revision, normalizeDSHConnection(sourceDraft.value))
    if (active) {
      replaceState(response.data)
      MessagePlugin.success(t('common.saveSuccess'))
    }
  } catch (error) {
    if (active) {
      sourceError.value = saveError(error)
      if (conflict.value) mappingError.value = sourceError.value
    }
  } finally {
    if (active) saving.value = false
  }
}

async function toggleActivation() {
  const current = state.value
  if (!current?.connection || saving.value || mappingsDirty.value) return
  saving.value = true
  activationError.value = ''
  try {
    const response = await setDSHActivation(props.tenantId, current.revision, !current.connection.enabled)
    if (active) {
      replaceState(response.data)
      MessagePlugin.success(t('common.saveSuccess'))
    }
  } catch (error) {
    if (active) activationError.value = saveError(error)
  } finally {
    if (active) saving.value = false
  }
}

function mappingProblem(entries: Map<string, string>) {
  const subjects = new Set<string>()
  for (const value of entries.values()) {
    const subject = value.trim()
    if (!subject || /\p{Cc}/u.test(subject)) return t('dshConnection.invalidSubject')
    if (subjects.has(subject)) return t('dshConnection.duplicate', { subject })
    subjects.add(subject)
  }
  return ''
}

async function saveMappings() {
  if (!state.value?.connection || !mappingsDirty.value || saving.value) return
  mappingError.value = mappingProblem(draft.value)
  if (mappingError.value) return
  const mappings = Array.from(draft.value, ([user_id, value]) => ({ subject: value.trim(), user_id }))
  saving.value = true
  try {
    const response = await saveDSHMappings(props.tenantId, state.value.revision, mappings)
    if (active) {
      replaceState(response.data)
      MessagePlugin.success(t('common.saveSuccess'))
    }
  } catch (error) {
    if (active) mappingError.value = saveError(error)
  } finally {
    if (active) saving.value = false
  }
}

function openImport() {
  importText.value = ''
  importError.value = ''
  importOpen.value = true
}

function applyImport() {
  if (!state.value?.connection || saving.value) return
  const entries = new Map(draft.value)
  const referenced = new Set<string>()
  const users = new Map<string, string>()
  const emails = new Map<string, string | null>()
  for (const row of roster.value) {
    if (row.status !== 'active') continue
    users.set(row.user_id, row.user_id)
    const email = row.email.toLowerCase()
    if (email) emails.set(email, emails.has(email) ? null : row.user_id)
  }
  const lines = importText.value.trim().split(/\r?\n/)
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue
    const fields = line.split(line.includes('\t') ? '\t' : ',').map(value => value.trim())
    const [subject, member] = fields
    const id = member && (users.get(member) ?? emails.get(member.toLowerCase()))
    if (fields.length !== 2 || !subject || !id || referenced.has(id)) {
      importError.value = t('dshConnection.invalidLine', { line: index + 1 })
      return
    }
    referenced.add(id)
    entries.set(id, subject)
  }
  importError.value = mappingProblem(entries)
  if (!importError.value) {
    draft.value = entries
    mappingError.value = ''
    query.value = ''
    importOpen.value = false
  }
}

function resetSyncPreview() {
  syncPreview.value = null
  syncSelected.value = new Set()
  syncError.value = ''
}

function openSync() {
  if (!state.value?.connection || saving.value || mappingsDirty.value) return
  syncMode.value = 'remote'
  syncAccount.value = ''
  syncPassword.value = ''
  syncJsonText.value = ''
  syncDefaultRole.value = 'contributor'
  syncMapAdmin.value = true
  syncDepartments.value = true
  resetSyncPreview()
  syncOpen.value = true
}

function toggleSyncItem(subject: string, checked: boolean) {
  const next = new Set(syncSelected.value)
  if (checked) next.add(subject)
  else next.delete(subject)
  syncSelected.value = next
}

function selectAllSyncable() {
  syncSelected.value = new Set(actionableSyncItems.value.map(item => item.subject))
}

function clearSyncSelection() {
  syncSelected.value = new Set()
}

async function fetchSyncPreview() {
  if (syncLoading.value || syncApplying.value || !state.value?.connection) return
  syncError.value = ''
  let payload:
    | { mode: 'remote'; account: string; password: string }
    | { mode: 'json'; employees: DSHSyncEmployeeInput[]; departments?: string[] }

  if (syncMode.value === 'remote') {
    const account = syncAccount.value.trim()
    if (!account || !syncPassword.value) {
      syncError.value = t('dshConnection.syncCredentialsRequired')
      return
    }
    payload = { mode: 'remote', account, password: syncPassword.value }
  } else {
    let parsed: unknown
    try {
      parsed = JSON.parse(syncJsonText.value.replace(/^\uFEFF/, ''))
    } catch {
      syncError.value = t('dshConnection.syncJsonInvalid')
      return
    }
    const list = Array.isArray(parsed)
      ? parsed
      : (parsed && typeof parsed === 'object' && Array.isArray((parsed as { employees?: unknown }).employees)
        ? (parsed as { employees: DSHSyncEmployeeInput[] }).employees
        : null)
    const departments = !Array.isArray(parsed) && parsed && typeof parsed === 'object' && Array.isArray((parsed as { departments?: unknown }).departments)
      ? (parsed as { departments: unknown[] }).departments.filter((d): d is string => typeof d === 'string' && !!d.trim())
      : undefined
    if (!list || !list.length) {
      syncError.value = t('dshConnection.syncJsonInvalid')
      return
    }
    payload = { mode: 'json', employees: list as DSHSyncEmployeeInput[], ...(departments?.length ? { departments } : {}) }
  }

  syncLoading.value = true
  try {
    const res = await previewDSHSync(props.tenantId, payload)
    if (active) {
      syncPreview.value = res.data
      syncSelected.value = new Set(res.data.items.filter(item => isSyncActionable(item.status)).map(item => item.subject))
    }
  } catch (error) {
    if (active) {
      syncPreview.value = null
      syncSelected.value = new Set()
      syncError.value = message(error)
    }
  } finally {
    if (active) syncLoading.value = false
  }
}

async function confirmSync() {
  if (!syncPreview.value || !canConfirmSync.value || syncApplying.value) return
  syncError.value = ''
  syncApplying.value = true
  try {
    const shouldSyncDepts = syncDepartments.value && syncPreviewDepartments.value.length > 0
    const boundItemsForDept = shouldSyncDepts
      ? syncPreview.value.items.filter(item => item.status === 'already_bound')
      : []
    const itemsToApply = [...selectedSyncItems.value, ...boundItemsForDept]
    const res = await applyDSHSync(props.tenantId, {
      revision: syncPreview.value.revision,
      default_role: syncDefaultRole.value,
      map_admin_role: syncMapAdmin.value,
      sync_departments: shouldSyncDepts,
      departments: shouldSyncDepts ? syncPreviewDepartments.value : undefined,
      items: itemsToApply.map(item => ({
        subject: item.subject,
        account: item.account,
        name: item.name,
        enterprise_role: item.enterprise_role,
        department: item.department,
        matched_user_id: item.matched_user_id,
      })),
    })
    if (active) {
      const members = await fetchAllTenantMembers(props.tenantId)
      if (!active) return
      roster.value = members
      replaceState(res.data.state)
      syncOpen.value = false
      syncPassword.value = ''
      const syncedDepts = res.data.synced_departments ?? 0
      MessagePlugin.success(
        syncedDepts > 0
          ? t('dshConnection.syncSuccessWithDepts', {
            bound: res.data.bound_mappings,
            created: res.data.created_users,
            departments: syncedDepts,
          })
          : t('dshConnection.syncSuccess', {
            bound: res.data.bound_mappings,
            created: res.data.created_users,
          }),
      )
    }
  } catch (error) {
    if (active) syncError.value = saveError(error)
  } finally {
    if (active) syncApplying.value = false
  }
}

async function openPush() {
  if (!state.value?.connection || saving.value || mappingsDirty.value) return
  pushMode.value = 'online'
  pushAccount.value = ''
  pushPassword.value = ''
  pushDefaultPassword.value = ''
  pushMapAdmin.value = true
  pushSyncDepts.value = true
  pushError.value = ''
  pushResult.value = null
  pushRoster.value = null
  pushSelected.value = new Set()
  pushOpen.value = true
  pushLoading.value = true
  try {
    const res = await exportDSHWorkspaceRoster(props.tenantId)
    if (active) {
      pushRoster.value = res.data
      pushSelected.value = new Set(res.data.members.map(m => m.user_id))
    }
  } catch (error) {
    if (active) pushError.value = message(error)
  } finally {
    if (active) pushLoading.value = false
  }
}

function togglePushMember(userId: string, checked: boolean) {
  const next = new Set(pushSelected.value)
  if (checked) next.add(userId)
  else next.delete(userId)
  pushSelected.value = next
}

function selectAllPushMembers() {
  pushSelected.value = new Set((pushRoster.value?.members ?? []).map(m => m.user_id))
}

function clearPushSelection() {
  pushSelected.value = new Set()
}

async function confirmPush() {
  if (pushMode.value === 'json' || pushResult.value) {
    pushOpen.value = false
    return
  }
  if (!pushRoster.value || !canConfirmPush.value || pushApplying.value) return
  if (pushDefaultPassword.value && pushDefaultPassword.value.length < 8) {
    pushError.value = t('dshConnection.pushPasswordTooShort')
    return
  }
  pushError.value = ''
  pushApplying.value = true
  try {
    const res = await pushToDSH(props.tenantId, {
      revision: pushRoster.value.revision,
      account: pushAccount.value.trim(),
      password: pushPassword.value,
      default_password: pushDefaultPassword.value || undefined,
      map_admin_role: pushMapAdmin.value,
      sync_departments: pushSyncDepts.value && pushRoster.value.departments.length > 0,
      user_ids: Array.from(pushSelected.value),
    })
    if (active) {
      pushResult.value = res.data
      pushPassword.value = ''
      replaceState(res.data.state)
      MessagePlugin.success(
        t('dshConnection.pushSuccessSummary', {
          created: res.data.created_in_dsh,
          matched: res.data.matched_in_dsh,
          bound: res.data.bound_mappings,
          departments: res.data.synced_departments,
        }),
      )
    }
  } catch (error) {
    if (active) pushError.value = saveError(error)
  } finally {
    if (active) pushApplying.value = false
  }
}

async function copyExportJson() {
  if (!pushExportJson.value) return
  try {
    await navigator.clipboard.writeText(pushExportJson.value)
    MessagePlugin.success(t('dshConnection.pushCopyJsonSuccess'))
  } catch {
    MessagePlugin.warning(t('common.copyFailed'))
  }
}

async function copyPushCredentials() {
  if (!pushCreatedCredentials.value.length) return
  const lines = pushCreatedCredentials.value.map(
    item => `${item.name}\t${item.account}\t${item.initial_password}\t${item.department || '-'}`,
  )
  try {
    await navigator.clipboard.writeText(lines.join('\n'))
    MessagePlugin.success(t('dshConnection.pushCopyCredentialsSuccess', { count: pushCreatedCredentials.value.length }))
  } catch {
    MessagePlugin.warning(t('common.copyFailed'))
  }
}

onMounted(load)
onBeforeUnmount(() => { active = false })
</script>

<style scoped>
.dsh-settings { display: grid; gap: 16px; }
.section-row { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.section-row > div:first-child { flex: 1 1 220px; min-width: 0; }
.section-row:first-child { padding-bottom: 16px; border-bottom: 1px solid var(--td-component-stroke); }
h3 { margin: 0; font-size: var(--app-text-base); }
p, small { color: var(--td-text-color-secondary); overflow-wrap: anywhere; }
p { margin: 5px 0 0; }
.mapping-table { width: 100%; table-layout: fixed; border-collapse: collapse; }
th, td { padding: 8px; text-align: start; overflow-wrap: anywhere; border-bottom: 1px solid var(--td-component-stroke); }
th { color: var(--td-text-color-secondary); font-weight: 500; }
small { display: block; }
.actions, .removed-row { display: flex; justify-content: flex-end; gap: 8px; align-items: center; }
.removed-row { justify-content: space-between; }
.sync-drawer { display: grid; gap: 14px; }
.sync-source-hint {
  font-size: 12px;
  color: var(--td-text-color-secondary);
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--td-bg-color-secondarycontainer);
  overflow-wrap: anywhere;
}
.sync-field-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.sync-field { display: grid; gap: 6px; }
.sync-field label { font-size: 12px; font-weight: 500; color: var(--td-text-color-secondary); }
.sync-summary { display: flex; flex-wrap: wrap; gap: 6px; }
.sync-options {
  display: grid;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--td-component-stroke);
}
.sync-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--td-text-color-secondary);
}
.sync-toolbar-actions { display: flex; gap: 4px; }
.sync-list {
  display: grid;
  gap: 6px;
  max-height: 320px;
  overflow-y: auto;
  padding: 6px;
  border-radius: 8px;
  border: 1px solid var(--td-component-stroke);
}
.sync-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: var(--td-bg-color-container);
}
.sync-row.is-disabled { opacity: 0.65; }
.sync-row-main { flex: 1 1 auto; min-width: 0; }
.sync-row-title { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 13px; }
.sync-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--td-text-color-secondary); }
.sync-row-status { flex: none; }
</style>
