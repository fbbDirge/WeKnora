<template>
  <t-form label-align="top" :data="source" :disabled="disabled">
    <t-form-item :label="t('dshConnection.issuer')" name="issuer">
      <t-input :model-value="source.issuer" placeholder="https://id.example.com" @update:model-value="update({ issuer: String($event) })" />
    </t-form-item>
    <t-form-item :label="t('dshConnection.audience')" name="audience">
      <t-input :model-value="source.audience" placeholder="https://kb.example.com/api/v1" @update:model-value="update({ audience: String($event) })" />
    </t-form-item>
    <t-form-item :label="t('dshConnection.enterprise')" name="enterprise_code">
      <t-input :model-value="source.enterprise_code" @update:model-value="update({ enterprise_code: String($event) })" />
    </t-form-item>
    <t-form-item :label="t('dshConnection.app')" name="app_code">
      <t-input :model-value="source.app_code" @update:model-value="update({ app_code: String($event) })" />
    </t-form-item>
    <t-form-item :label="t('dshConnection.publicKey')" name="public_key_pem">
      <t-textarea :model-value="source.public_key_pem" :autosize="{ minRows: 3, maxRows: 7 }" placeholder="-----BEGIN PUBLIC KEY-----"
        @update:model-value="update({ public_key_pem: $event })" />
    </t-form-item>
    <t-form-item :label="t('dshConnection.enable')" name="enabled">
      <t-switch :model-value="source.enabled" :aria-label="t('dshConnection.enable')" @update:model-value="update({ enabled: $event === true })" />
    </t-form-item>
  </t-form>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { DSHConnection } from '@/api/tenant/dsh-source'

defineProps<{ disabled?: boolean }>()
const source = defineModel<DSHConnection>({ required: true })
const { t } = useI18n()

function update(fields: Partial<DSHConnection>) {
  source.value = { ...source.value, ...fields }
}
</script>
