<template>
  <section class="registration">
    <label for="dsh-workspace-search">{{ t('system.dshRegistration.workspace') }}</label>
    <t-select :model-value="workspace?.id" :options="options" :loading="searching"
      :input-props="{ id: 'dsh-workspace-search', 'aria-label': t('system.dshRegistration.workspace') }"
      :placeholder="t('system.dshRegistration.search')" :disabled="editing || saving" filterable
      :filter="() => true" @search="search" @change="selectWorkspace" />
    <t-alert v-if="searchError" theme="error" :message="searchError">
      <template #operation><t-button variant="text" @click="search(keyword)">{{ t('common.retry') }}</t-button></template>
    </t-alert>

    <t-loading v-if="loading" size="small" :text="t('common.loading')" />
    <t-alert v-else-if="loadError" theme="error" :message="loadError">
      <template #operation><t-button variant="text" @click="load">{{ t('common.retry') }}</t-button></template>
    </t-alert>
    <div v-else-if="registration" class="source-row">
      <div>
        <h3>{{ t('dshConnection.source') }}</h3>
        <p v-if="registration.connection">
          {{ registration.connection.enterprise_code }} · {{ registration.connection.app_code }} · {{ registration.connection.issuer }}
        </p>
        <p v-else>{{ t('system.dshRegistration.unregistered') }}</p>
      </div>
      <t-tag v-if="registration.connection" :theme="registration.connection.enabled ? 'success' : 'default'">
        {{ registration.connection.enabled ? t('common.on') : t('common.off') }}
      </t-tag>
      <t-button variant="outline" @click="openEditor">{{ t('dshConnection.configure') }}</t-button>
    </div>

    <SettingDrawer v-model:visible="editing" :title="t('dshConnection.configure')"
      :description="workspace ? workspaceLabel(workspace) : ''" icon="secured" :cancel-disabled="saving"
      :confirm-loading="saving" :confirm-disabled="!canSave" @confirm="save">
      <DSHSourceFields v-model="draft" :disabled="saving" />
      <t-checkbox v-if="clearsMappings" v-model="confirmClear" :disabled="saving">
        {{ t('dshConnection.confirmClear', { count: registration?.mapping_count }) }}
      </t-checkbox>
      <t-alert v-if="saveError" theme="error" :message="saveError">
        <template v-if="conflict" #operation>
          <t-button variant="text" @click="load">{{ t('common.refresh') }}</t-button>
        </template>
      </t-alert>
    </SettingDrawer>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { MessagePlugin } from 'tdesign-vue-next'
import SettingDrawer from '@/components/settings/SettingDrawer.vue'
import DSHSourceFields from '@/views/settings/components/DSHSourceFields.vue'
import { changesDSHIdentity, newDSHConnection, normalizeDSHConnection, validDSHConnection } from '@/api/tenant/dsh-source'
import {
  findDSHWorkspaces, getDSHRegistration, saveDSHRegistration,
  type DSHWorkspace, type DSHRegistration,
} from '@/api/system/dsh-connections'

const { t } = useI18n()
const results = ref<DSHWorkspace[]>([])
const workspace = ref<DSHWorkspace>()
const registration = ref<DSHRegistration>()
const keyword = ref('')
const searching = ref(false)
const loading = ref(false)
const editing = ref(false)
const saving = ref(false)
const searchError = ref('')
const loadError = ref('')
const saveError = ref('')
const draft = ref(newDSHConnection())
const conflict = ref(false)
const confirmClear = ref(false)
let searchVersion = 0
let loadVersion = 0

const workspaceLabel = (row: DSHWorkspace) => `${row.name} · ${row.id}`
const options = computed(() => {
  const list = [...results.value]
  if (workspace.value && !list.some(row => row.id === workspace.value?.id)) list.unshift(workspace.value)
  return list.map(row => ({ value: row.id, label: workspaceLabel(row) }))
})
const clearsMappings = computed(() => !!registration.value?.connection && registration.value.mapping_count > 0 &&
  changesDSHIdentity(registration.value.connection, draft.value))
const canSave = computed(() => !!registration.value && !conflict.value && validDSHConnection(draft.value) &&
  (!clearsMappings.value || confirmClear.value))

function errorMessage(error: unknown) {
  return typeof error === 'object' && error && 'message' in error && typeof error.message === 'string'
    ? error.message : t('common.operationFailed')
}

async function search(value: string) {
  const version = ++searchVersion
  keyword.value = value
  searching.value = true
  searchError.value = ''
  try {
    const response = await findDSHWorkspaces(value.trim())
    if (version === searchVersion) results.value = response.data
  } catch (error) {
    if (version === searchVersion) {
      results.value = []
      searchError.value = errorMessage(error)
    }
  } finally {
    if (version === searchVersion) searching.value = false
  }
}

function selectWorkspace(id: unknown) {
  if (editing.value || saving.value || id === workspace.value?.id) return
  const row = results.value.find(item => item.id === id)
  if (!row) return
  workspace.value = row
  void load()
}

async function load() {
  if (!workspace.value || saving.value) return
  const version = ++loadVersion
  registration.value = undefined
  editing.value = false
  loadError.value = ''
  loading.value = true
  try {
    const response = await getDSHRegistration(workspace.value.id)
    if (version === loadVersion) registration.value = response.data
  } catch (error) {
    if (version === loadVersion) loadError.value = errorMessage(error)
  } finally {
    if (version === loadVersion) loading.value = false
  }
}

function openEditor() {
  if (!registration.value || saving.value) return
  draft.value = { ...(registration.value.connection ?? newDSHConnection()) }
  confirmClear.value = false
  conflict.value = false
  saveError.value = ''
  editing.value = true
}

async function save() {
  if (!editing.value || !canSave.value || !registration.value || !workspace.value || saving.value) return
  const version = loadVersion
  saving.value = true
  saveError.value = ''
  try {
    const response = await saveDSHRegistration(workspace.value.id, registration.value.revision, normalizeDSHConnection(draft.value))
    if (version !== loadVersion) return
    registration.value = response.data
    editing.value = false
    MessagePlugin.success(t('common.saveSuccess'))
  } catch (error) {
    if (version !== loadVersion) return
    conflict.value = typeof error === 'object' && !!error && 'status' in error && error.status === 409
    saveError.value = conflict.value ? t('dshConnection.conflict', { detail: errorMessage(error) }) : errorMessage(error)
  } finally {
    if (version === loadVersion) saving.value = false
  }
}

onMounted(() => search(''))
onBeforeUnmount(() => { ++searchVersion; ++loadVersion })
</script>

<style scoped>
.registration { display: grid; gap: 12px; }
.registration > label, h3 { font-size: var(--app-text-base); font-weight: 500; }
.registration > .t-select__wrap { max-width: 480px; }
.source-row { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; padding-top: 16px; border-top: 1px solid var(--td-component-stroke); }
.source-row > div:first-child { flex: 1 1 220px; }
h3, p { margin: 0; }
p { margin-top: 4px; color: var(--td-text-color-secondary); overflow-wrap: anywhere; }
</style>
