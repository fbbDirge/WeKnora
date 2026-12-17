<template>
  <div class="permission-groups">
    <header class="section-header">
      <div class="section-header__top">
        <h2>{{ t('permissionGroups.title') }}</h2>
        <div class="header-controls">
          <label class="isolation-inline">
            <span>{{ t('permissionGroups.isolationTitle') }}</span>
            <t-switch
              size="small"
              :value="policy.isolation_enabled"
              :loading="policySaving"
              :disabled="loading || !!loadError || saving || policySaving"
              @change="toggleIsolation"
            />
          </label>
          <t-button theme="primary" :disabled="loading || !!loadError || saving || policySaving" @click="openEditor()">
            <template #icon><t-icon name="add" /></template>
            {{ t('permissionGroups.createDept') }}
          </t-button>
        </div>
      </div>
      <p class="section-description">{{ t('permissionGroups.matrixDescription') }}</p>
    </header>

    <t-loading v-if="loading" size="small" :text="t('common.loading')" />
    <div v-else-if="loadError" role="alert">
      {{ loadError }}
      <t-button variant="text" @click="load">{{ t('common.retry') }}</t-button>
    </div>

    <template v-else>
      <t-alert
        v-if="!policy.isolation_enabled"
        theme="info"
        class="matrix-banner"
        :message="t('permissionGroups.isolationOffShort')"
      />

      <div v-if="knowledgeBases.length > 6 || groups.length > 8" class="matrix-toolbar">
        <t-input
          v-model="query"
          clearable
          size="small"
          :placeholder="t('permissionGroups.searchMatrix')"
          class="matrix-search"
        />
      </div>

      <div class="matrix-shell">
        <table class="perm-matrix">
          <thead>
            <tr>
              <th class="col-dept sticky-col sticky-dept">{{ t('permissionGroups.colDepartment') }}</th>
              <th class="col-members sticky-col sticky-members">{{ t('permissionGroups.colMembers') }}</th>
              <th v-for="kb in filteredBases" :key="kb.id" class="col-kb" :title="kb.name">
                <span class="kb-col-title">{{ kb.name }}</span>
              </th>
              <th v-if="!filteredBases.length" class="col-kb col-kb--empty">
                {{ t(knowledgeBases.length ? 'common.noResult' : 'permissionGroups.noBases') }}
              </th>
            </tr>
          </thead>
          <tbody>
            <!-- Top Row: Company-wide public defaults -->
            <tr class="row-public">
              <td class="col-dept sticky-col sticky-dept">
                <div class="dept-cell">
                  <div class="dept-title-row">
                    <strong>{{ t('permissionGroups.publicRowName') }}</strong>
                    <t-tag size="small" theme="primary" variant="light">{{ t('permissionGroups.publicRowTag') }}</t-tag>
                  </div>
                  <span class="dept-sub">{{ t('permissionGroups.publicRowDesc') }}</span>
                </div>
              </td>
              <td class="col-members sticky-col sticky-members">
                <span class="public-members-label">{{ t('permissionGroups.allMembersLabel', { count: members.length }) }}</span>
              </td>
              <td v-for="kb in filteredBases" :key="'pub-' + kb.id" class="col-kb">
                <select
                  class="perm-select"
                  :class="'is-' + kbDefaultPermission(kb.id)"
                  :value="kbDefaultPermission(kb.id)"
                  :disabled="isCellSaving('public', kb.id) || saving"
                  :aria-label="`${t('permissionGroups.publicRowName')} · ${kb.name}`"
                  @change="onPublicCellChange(kb.id, ($event.target as HTMLSelectElement).value as KnowledgeBaseDefaultPermission)"
                >
                  <option value="none">{{ t('permissionGroups.matrixNone') }}</option>
                  <option value="viewer">{{ t('permissionGroups.viewer') }}</option>
                  <option value="editor">{{ t('permissionGroups.editorShort') }}</option>
                </select>
              </td>
              <td v-if="!filteredBases.length" class="col-kb col-kb--empty">—</td>
            </tr>

            <!-- Department rows -->
            <tr v-for="group in filteredGroups" :key="group.id">
              <td class="col-dept sticky-col sticky-dept">
                <div class="dept-cell">
                  <div class="dept-title-row">
                    <strong>{{ group.name }}</strong>
                    <div class="dept-actions">
                      <button
                        type="button"
                        class="icon-btn"
                        :title="t('common.edit')"
                        :disabled="saving"
                        @click="openEditor(group)"
                      >
                        <t-icon name="edit" size="14px" />
                      </button>
                      <button
                        type="button"
                        class="icon-btn icon-btn--danger"
                        :title="t('common.delete')"
                        :disabled="saving"
                        @click="deleting = group"
                      >
                        <t-icon name="delete" size="14px" />
                      </button>
                    </div>
                  </div>
                </div>
              </td>
              <td class="col-members sticky-col sticky-members">
                <button type="button" class="members-trigger" :disabled="saving" @click="openEditor(group)">
                  <span class="members-count">{{ t('permissionGroups.memberCountShort', { count: group.member_ids.length }) }}</span>
                  <span class="members-preview">
                    {{ memberPreviewText(group.member_ids) || t('permissionGroups.assignMembersHint') }}
                  </span>
                </button>
              </td>
              <td v-for="kb in filteredBases" :key="group.id + '-' + kb.id" class="col-kb">
                <select
                  class="perm-select"
                  :class="cellSelectClass(group, kb.id)"
                  :value="groupKBPermission(group, kb.id)"
                  :disabled="isCellSaving(group.id, kb.id) || saving"
                  :aria-label="`${group.name} · ${kb.name}`"
                  @change="onGroupCellChange(group, kb.id, ($event.target as HTMLSelectElement).value as KnowledgeBasePermission | 'none')"
                >
                  <option value="none">{{ inheritedNoneLabel(kb.id) }}</option>
                  <option value="viewer">{{ t('permissionGroups.viewer') }}</option>
                  <option value="editor">{{ t('permissionGroups.editorShort') }}</option>
                  <option v-if="groupKBPermission(group, kb.id) === 'admin'" value="admin">{{ t('permissionGroups.admin') }}</option>
                </select>
              </td>
              <td v-if="!filteredBases.length" class="col-kb col-kb--empty">—</td>
            </tr>

            <tr v-if="!filteredGroups.length" class="row-empty">
              <td :colspan="Math.max(3, filteredBases.length + 2)">
                {{ t(groups.length ? 'common.noResult' : 'permissionGroups.matrixEmptyDepts') }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <!-- Lightweight Department Name + Members Drawer -->
    <SettingDrawer
      v-model:visible="editorOpen"
      icon="usergroup"
      :title="editingId ? t('permissionGroups.editDept') : t('permissionGroups.createDept')"
      :confirm-disabled="!name.trim() || saving"
      :confirm-loading="saving"
      :cancel-disabled="saving"
      :close-on-overlay-click="!saving"
      :close-on-esc-keydown="!saving"
      @confirm="save"
      @cancel="editorOpen = false"
    >
      <t-form label-align="top" @submit="save">
        <t-form-item :label="t('permissionGroups.deptName')" required-mark>
          <t-input v-model="name" :maxlength="128" :placeholder="t('permissionGroups.namePlaceholder')" />
        </t-form-item>
        <t-form-item :label="t('permissionGroups.members')">
          <t-select
            v-model="memberIds"
            multiple
            filterable
            clearable
            :options="memberOptions"
            :popup-props="{ zIndex: 3000 }"
            :min-collapsed-num="4"
            :placeholder="t('permissionGroups.chooseMembers')"
          />
          <p class="field-hint">{{ t('permissionGroups.deptMemberSyncHint') }}</p>
          <t-alert
            v-if="hasViewerSelected"
            theme="warning"
            class="inline-alert"
            :message="t('permissionGroups.viewerCapWarning')"
          />
        </t-form-item>
      </t-form>
    </SettingDrawer>

    <t-dialog
      :visible="!!deleting"
      :header="t('common.confirmDelete')"
      :z-index="3000"
      :confirm-btn="{ content: t('common.delete'), theme: 'danger', loading: saving }"
      :cancel-btn="t('common.cancel')"
      @close="!saving && (deleting = undefined)"
      @confirm="remove"
    >
      <p>{{ t('permissionGroups.deleteConfirm', { name: deleting?.name }) }}</p>
      <t-alert
        v-if="groups.length === 1"
        :theme="policy.explicit && policy.isolation_enabled ? 'info' : 'warning'"
        :message="policy.explicit && policy.isolation_enabled ? t('permissionGroups.lastGroupExplicit') : t('permissionGroups.lastGroup')"
      />
    </t-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { MessagePlugin } from 'tdesign-vue-next'
import SettingDrawer from '@/components/settings/SettingDrawer.vue'
import { listKnowledgeBases } from '@/api/knowledge-base'
import { fetchAllTenantMembers, type TenantMember } from '@/api/tenant/members'
import {
  deletePermissionGroup,
  getWorkspacePermissionOverview,
  listPermissionGroups,
  savePermissionGroup,
  setKnowledgeBaseDefaultPermission,
  setWorkspacePermissionPolicy,
  type KnowledgeBaseDefaultPermission,
  type KnowledgeBasePermission,
  type KnowledgeBasePermissionPolicy,
  type PermissionGroup,
  type PermissionGroupInput,
  type WorkspacePermissionPolicy,
} from '@/api/tenant/permission-groups'

const props = defineProps<{ tenantId: number }>()
const { t } = useI18n()

const policy = ref<WorkspacePermissionPolicy>({ isolation_enabled: false, explicit: false })
const groups = ref<PermissionGroup[]>([])
const kbPolicies = ref<KnowledgeBasePermissionPolicy[]>([])
const members = ref<TenantMember[]>([])
const knowledgeBases = ref<{ id: string; name: string }[]>([])

const loading = ref(true)
const loadError = ref('')
const saving = ref(false)
const policySaving = ref(false)
const savingCells = ref(new Set<string>())

// Lightweight department drawer (name + members only; KB grants edited directly in matrix)
const editorOpen = ref(false)
const editingId = ref<string>()
const deleting = ref<PermissionGroup>()
const name = ref('')
const memberIds = ref<string[]>([])
const query = ref('')

let active = true

const memberById = computed(() => {
  const map = new Map<string, TenantMember>()
  for (const m of members.value) map.set(m.user_id, m)
  return map
})

const kbPolicyById = computed(() => {
  const map = new Map<string, KnowledgeBasePermissionPolicy>()
  for (const p of kbPolicies.value) map.set(p.knowledge_base_id, p)
  return map
})

const memberOptions = computed(() => members.value.map(m => {
  const roleLabel = m.role === 'owner' || m.role === 'admin'
    ? `${t(`tenantMember.role.${m.role}`)} · ${t('permissionGroups.roleAllAccessTag')}`
    : m.role === 'viewer'
      ? `${t(`tenantMember.role.${m.role}`)} · ${t('permissionGroups.viewerCappedShort')}`
      : t(`tenantMember.role.${m.role}`)
  return {
    value: m.user_id,
    label: [m.username, m.email, roleLabel].filter(Boolean).join(' · '),
  }
}))

const hasViewerSelected = computed(() =>
  memberIds.value.some(uid => memberById.value.get(uid)?.role === 'viewer'),
)

const filteredBases = computed(() => {
  const term = query.value.trim().toLowerCase()
  if (!term) return knowledgeBases.value
  const matchingKBs = knowledgeBases.value.filter(kb => kb.name.toLowerCase().includes(term))
  return matchingKBs.length ? matchingKBs : knowledgeBases.value
})

const filteredGroups = computed(() => {
  const term = query.value.trim().toLowerCase()
  if (!term) return groups.value
  const matchingDepts = groups.value.filter(g => g.name.toLowerCase().includes(term))
  return matchingDepts.length ? matchingDepts : groups.value
})

function kbDefaultPermission(kbId: string): KnowledgeBaseDefaultPermission {
  return kbPolicyById.value.get(kbId)?.default_permission ?? 'none'
}

function groupKBPermission(group: PermissionGroup, kbId: string): KnowledgeBasePermission | 'none' {
  return group.knowledge_bases.find(g => g.knowledge_base_id === kbId)?.permission ?? 'none'
}

function inheritedNoneLabel(kbId: string) {
  const pub = kbDefaultPermission(kbId)
  if (pub === 'viewer') return t('permissionGroups.inheritedViewer')
  if (pub === 'editor') return t('permissionGroups.inheritedEditor')
  return t('permissionGroups.matrixNone')
}

function cellSelectClass(group: PermissionGroup, kbId: string) {
  const perm = groupKBPermission(group, kbId)
  if (perm !== 'none') return `is-${perm}`
  const pub = kbDefaultPermission(kbId)
  return pub !== 'none' ? 'is-inherited' : 'is-none'
}

function memberPreviewText(userIds: string[]) {
  if (!userIds.length) return ''
  const names = userIds
    .map(uid => memberById.value.get(uid)?.username || memberById.value.get(uid)?.email || uid)
  if (names.length <= 2) return names.join('、')
  return `${names.slice(0, 2).join('、')} +${names.length - 2}`
}

function cellKey(rowId: string, kbId: string) {
  return `${rowId}:${kbId}`
}

function isCellSaving(rowId: string, kbId: string) {
  return savingCells.value.has(cellKey(rowId, kbId))
}

function setCellSaving(rowId: string, kbId: string, busy: boolean) {
  const next = new Set(savingCells.value)
  if (busy) next.add(cellKey(rowId, kbId))
  else next.delete(cellKey(rowId, kbId))
  savingCells.value = next
}

function errorMessage(error: unknown, fallback: string) {
  return typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' && error.message
    ? error.message : fallback
}

async function fetchOverviewOrGroups() {
  if (typeof getWorkspacePermissionOverview === 'function') {
    const res = await getWorkspacePermissionOverview(props.tenantId)
    return res.data
  }
  const groupRes = await listPermissionGroups(props.tenantId)
  return {
    policy: { isolation_enabled: groupRes.data.length > 0, explicit: false },
    groups: groupRes.data,
    knowledge_base_policies: [],
  }
}

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const [overview, roster, kbResult] = await Promise.all([
      fetchOverviewOrGroups(),
      fetchAllTenantMembers(props.tenantId),
      listKnowledgeBases(),
    ])
    if (!active) return
    policy.value = overview.policy
    groups.value = overview.groups ?? []
    kbPolicies.value = overview.knowledge_base_policies ?? []
    members.value = roster.filter(m => m.status === 'active')
    knowledgeBases.value = kbResult.data
  } catch (error) {
    loadError.value = errorMessage(error, t('common.operationFailed'))
  } finally {
    loading.value = false
  }
}

async function toggleIsolation(enabled: boolean) {
  if (policySaving.value || saving.value) return
  policySaving.value = true
  try {
    const res = await setWorkspacePermissionPolicy(props.tenantId, Boolean(enabled))
    if (!active) return
    policy.value = res.data
    MessagePlugin.success(t('common.saveSuccess'))
  } catch (error) {
    if (active) MessagePlugin.error(errorMessage(error, t('common.saveFailed')))
  } finally {
    if (active) policySaving.value = false
  }
}

async function onPublicCellChange(kbId: string, nextPerm: KnowledgeBaseDefaultPermission) {
  if (isCellSaving('public', kbId)) return
  const prevPolicies = kbPolicies.value.map(p => ({ ...p }))
  // Optimistic update
  const idx = kbPolicies.value.findIndex(p => p.knowledge_base_id === kbId)
  if (idx >= 0) {
    kbPolicies.value[idx] = { ...kbPolicies.value[idx], default_permission: nextPerm }
  } else if (nextPerm !== 'none') {
    kbPolicies.value = [...kbPolicies.value, { knowledge_base_id: kbId, default_permission: nextPerm, member_grants: [] }]
  }
  setCellSaving('public', kbId, true)
  try {
    await setKnowledgeBaseDefaultPermission(props.tenantId, kbId, nextPerm)
    if (active) MessagePlugin.success(t('common.saveSuccess'))
  } catch (error) {
    if (active) {
      kbPolicies.value = prevPolicies
      MessagePlugin.error(errorMessage(error, t('common.saveFailed')))
    }
  } finally {
    if (active) setCellSaving('public', kbId, false)
  }
}

async function onGroupCellChange(group: PermissionGroup, kbId: string, nextPerm: KnowledgeBasePermission | 'none') {
  if (isCellSaving(group.id, kbId)) return
  const prevGrants = group.knowledge_bases.map(g => ({ ...g }))
  const nextGrants = group.knowledge_bases.filter(g => g.knowledge_base_id !== kbId)
  if (nextPerm !== 'none') {
    nextGrants.push({ knowledge_base_id: kbId, permission: nextPerm })
  }
  group.knowledge_bases = nextGrants
  setCellSaving(group.id, kbId, true)
  try {
    await savePermissionGroup(props.tenantId, {
      name: group.name,
      member_ids: [...group.member_ids],
      knowledge_bases: nextGrants,
    }, group.id)
    if (active) MessagePlugin.success(t('common.saveSuccess'))
  } catch (error) {
    if (active) {
      group.knowledge_bases = prevGrants
      MessagePlugin.error(errorMessage(error, t('common.saveFailed')))
    }
  } finally {
    if (active) setCellSaving(group.id, kbId, false)
  }
}

function openEditor(group?: PermissionGroup) {
  editingId.value = group?.id
  name.value = group?.name ?? ''
  memberIds.value = [...(group?.member_ids ?? [])]
  editorOpen.value = true
}

async function save() {
  if (!editorOpen.value || saving.value || !name.value.trim()) return
  saving.value = true
  try {
    const existing = editingId.value ? groups.value.find(g => g.id === editingId.value) : undefined
    const input: PermissionGroupInput = {
      name: name.value.trim(),
      member_ids: [...memberIds.value],
      knowledge_bases: existing ? existing.knowledge_bases.map(g => ({ ...g })) : [],
    }
    await savePermissionGroup(props.tenantId, input, editingId.value)
    if (!active) return
    editorOpen.value = false
    MessagePlugin.success(t('common.saveSuccess'))
    await load()
  } catch (error) {
    if (active) MessagePlugin.error(errorMessage(error, t('common.saveFailed')))
  } finally {
    saving.value = false
  }
}

async function remove() {
  if (!deleting.value || saving.value) return
  saving.value = true
  try {
    await deletePermissionGroup(props.tenantId, deleting.value.id)
    if (!active) return
    deleting.value = undefined
    MessagePlugin.success(t('common.deleteSuccess'))
    await load()
  } catch (error) {
    if (active) MessagePlugin.error(errorMessage(error, t('common.deleteFailed')))
  } finally {
    saving.value = false
  }
}

onMounted(load)
onBeforeUnmount(() => { active = false })
</script>

<style scoped lang="less">
@import (reference) '@/components/css/settings-section.less';
.section-header { .settings-section-header(); }

.header-controls {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-shrink: 0;
}

.isolation-inline {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: var(--app-text-sm);
  color: var(--td-text-color-secondary);
  cursor: pointer;
  user-select: none;
}

.matrix-banner {
  margin-bottom: 12px;
}

.matrix-toolbar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 10px;
}

.matrix-search {
  max-width: 260px;
}

.matrix-shell {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--td-component-stroke);
  border-radius: var(--app-radius-md, 8px);
  background: var(--td-bg-color-container);
}

.perm-matrix {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: var(--app-text-sm);

  th,
  td {
    padding: 10px 12px;
    border-bottom: 1px solid var(--td-component-stroke);
    border-right: 1px solid var(--td-component-stroke);
    vertical-align: middle;
    &:last-child {
      border-right: none;
    }
  }

  tbody tr:last-child td {
    border-bottom: none;
  }

  thead th {
    background: var(--td-bg-color-secondarycontainer);
    color: var(--td-text-color-primary);
    font-weight: 600;
    text-align: left;
    white-space: nowrap;
  }
}

.sticky-col {
  position: sticky;
  background: var(--td-bg-color-container);
  z-index: 2;
}

thead .sticky-col {
  background: var(--td-bg-color-secondarycontainer);
  z-index: 3;
}

.sticky-dept {
  left: 0;
  min-width: 156px;
  max-width: 196px;
}

.sticky-members {
  left: 156px;
  min-width: 148px;
  max-width: 184px;
  box-shadow: 2px 0 6px -4px rgba(0, 0, 0, 0.12);
}

.col-kb {
  min-width: 128px;
  text-align: center;
}

thead .col-kb {
  text-align: center;
}

.kb-col-title {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  white-space: normal;
  line-height: 1.3;
  max-width: 152px;
  margin: 0 auto;
}

.col-kb--empty {
  color: var(--td-text-color-placeholder);
  text-align: center;
}

.row-public {
  td {
    background: var(--td-bg-color-secondarycontainer);
  }
  .sticky-col {
    background: var(--td-bg-color-secondarycontainer);
  }
}

.row-empty td {
  text-align: center;
  padding: 24px 16px;
  color: var(--td-text-color-secondary);
}

.dept-cell {
  display: grid;
  gap: 2px;
}

.dept-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.dept-sub {
  font-size: 12px;
  color: var(--td-text-color-secondary);
}

.dept-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  opacity: 0.65;
  transition: opacity 0.15s ease;
}

tr:hover .dept-actions {
  opacity: 1;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--td-text-color-secondary);
  cursor: pointer;
  &:hover:not(:disabled) {
    background: var(--td-bg-color-container-hover);
    color: var(--td-text-color-primary);
  }
  &--danger:hover:not(:disabled) {
    color: var(--td-error-color);
  }
  &:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
}

.public-members-label {
  color: var(--td-text-color-secondary);
  font-size: 12px;
}

.members-trigger {
  width: 100%;
  display: grid;
  gap: 2px;
  text-align: left;
  padding: 4px 6px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  cursor: pointer;
  &:hover:not(:disabled) {
    background: var(--td-bg-color-container-hover);
    border-color: var(--td-component-border);
  }
  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
}

.members-count {
  font-weight: 500;
  color: var(--td-text-color-primary);
  font-size: 12px;
}

.members-preview {
  font-size: 12px;
  color: var(--td-text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.perm-select {
  width: 100%;
  max-width: 118px;
  padding: 5px 8px;
  font: inherit;
  font-size: 12px;
  border-radius: 6px;
  border: 1px solid var(--td-component-border);
  background: var(--td-bg-color-container);
  color: var(--td-text-color-secondary);
  cursor: pointer;
  text-align: center;

  &.is-none {
    color: var(--td-text-color-placeholder);
  }

  &.is-inherited {
    color: var(--td-brand-color);
    border-style: dashed;
    border-color: var(--td-brand-color-light-active, var(--td-component-border));
    background: transparent;
  }

  &.is-viewer {
    color: var(--td-brand-color);
    border-color: var(--td-brand-color-light-active, var(--td-brand-color));
    background: var(--td-brand-color-light, rgba(0, 82, 217, 0.08));
    font-weight: 500;
  }

  &.is-editor,
  &.is-admin {
    color: var(--td-success-color);
    border-color: var(--td-success-color-light-active, var(--td-success-color));
    background: var(--td-success-color-light, rgba(0, 168, 112, 0.1));
    font-weight: 500;
  }

  &:disabled {
    opacity: 0.55;
    cursor: wait;
  }
}

.field-hint {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--td-text-color-secondary);
}

.inline-alert {
  margin-top: 8px;
}
</style>
