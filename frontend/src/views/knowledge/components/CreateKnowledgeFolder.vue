<template>
  <t-button variant="outline" theme="default" @click="open">
    <template #icon><t-icon name="folder-add" /></template>
    {{ t('knowledgeBase.folderTree.create') }}
  </t-button>
  <t-dialog
    :visible="visible"
    :header="t('knowledgeBase.folderTree.create')"
    :confirm-btn="{ content: t('knowledgeBase.moveToFolder.newFolderCreate'), disabled: !name.trim(), loading: saving }"
    :cancel-btn="{ content: t('common.cancel'), disabled: saving }"
    width="min(420px, 92vw)"
    destroy-on-close
    @close="close"
    @confirm="submit"
  >
    <t-input
      v-model="name"
      :placeholder="t('knowledgeBase.folderTree.renamePlaceholder')"
      :status="error ? 'error' : undefined"
      :tips="error || (parent
        ? t('knowledgeBase.moveToFolder.newFolderHintUnder', { folder: parent })
        : t('knowledgeBase.moveToFolder.newFolderHintRoot'))"
      :disabled="saving"
      autofocus
      @change="error = ''"
      @enter="submit"
    />
  </t-dialog>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { createKnowledgeFolder } from '@/api/knowledge-base/index'
import { newFolderPath } from '../folderTree'

const props = defineProps<{ kbId: string; parentPath: string }>()
const emit = defineEmits<{ created: [path: string] }>()
const { t } = useI18n()
const visible = ref(false)
const saving = ref(false)
const name = ref('')
const parent = ref('')
const error = ref('')

function open() {
  parent.value = props.parentPath
  name.value = ''
  error.value = ''
  visible.value = true
}

function close() {
  if (!saving.value) visible.value = false
}

async function submit() {
  if (!visible.value || saving.value || !name.value.trim()) return
  const path = newFolderPath(parent.value, name.value)
  if (!path) {
    error.value = t('knowledgeBase.folderTree.invalidName')
    return
  }
  saving.value = true
  try {
    const result = await createKnowledgeFolder(props.kbId, path)
    visible.value = false
    emit('created', result.data.folder_path)
  } catch (err: any) {
    error.value = err?.status === 409
      ? t('knowledgeBase.moveToFolder.duplicate')
      : err?.message || t('knowledgeBase.folderTree.createFailed')
  } finally {
    saving.value = false
  }
}
</script>
