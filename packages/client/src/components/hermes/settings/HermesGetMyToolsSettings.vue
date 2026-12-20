<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { NInput, NInputNumber, NSwitch, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { isStoredSuperAdmin } from '@/api/client'
import { fetchGetMyTools, saveGetMyTools, type GetMyToolsSettings } from '@/api/studio/tool-load'
import { useProfilesStore } from '@/stores/hermes/profiles'
import SettingRow from './SettingRow.vue'

/**
 * Settings → Tools → getmytools for this profile (config.yaml `tools.getmytools`,
 * docs/getmytools.md): on, the picker model, tools per ask. `/getmytools` in a
 * chat flips the same switch.
 */
const { t } = useI18n()
const message = useMessage()
const profiles = useProfilesStore()
const canEdit = isStoredSuperAdmin()
const profile = computed(() => profiles.activeProfileName || 'default')
const settings = ref<GetMyToolsSettings>({ enabled: false, model: '', max: 3 })
const modelDraft = ref('')
const loaded = ref(false)
const saving = ref(false)

async function load() {
  loaded.value = false
  try {
    settings.value = await fetchGetMyTools(profile.value)
    modelDraft.value = settings.value.model
    loaded.value = true
  } catch {
    message.error(t('toolLoad.loadFailed'))
  }
}

onMounted(load)
watch(profile, load)

async function save(patch: Partial<GetMyToolsSettings>) {
  const next = { ...settings.value, ...patch }
  saving.value = true
  try {
    await saveGetMyTools(next, profile.value)
    settings.value = next
    message.success(t('toolLoad.saved'))
  } catch (error: any) {
    message.error(error?.message || t('toolLoad.failed'))
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="settings-section getmytools-settings" data-testid="getmytools-settings">
    <h3 class="section-title">{{ t('getMyTools.title') }}</h3>
    <p class="section-hint">{{ t('getMyTools.hint') }}</p>
    <p v-if="!canEdit" class="section-hint" role="status">{{ t('getMyTools.onlyAdmins') }}</p>

    <SettingRow :label="t('getMyTools.switchLabel', { profile })" :hint="t('getMyTools.switchHint')">
      <div class="getmytools-control">
        <span class="getmytools-state">{{ settings.enabled ? t('toolLoad.stateOn') : t('toolLoad.stateOff') }}</span>
        <NSwitch
          :value="settings.enabled"
          :disabled="!loaded || saving || !canEdit"
          :loading="saving"
          :aria-label="t('getMyTools.switchLabel', { profile })"
          data-testid="getmytools-switch"
          @update:value="(on: boolean) => save({ enabled: on })"
        />
      </div>
    </SettingRow>

    <SettingRow :label="t('getMyTools.modelLabel')" :hint="t('getMyTools.modelHint')">
      <NInput
        v-model:value="modelDraft"
        :placeholder="t('getMyTools.modelPlaceholder')"
        :disabled="!loaded || !canEdit"
        size="small"
        class="getmytools-input"
        :aria-label="t('getMyTools.modelLabel')"
        data-testid="getmytools-model"
        @blur="modelDraft.trim() !== settings.model && save({ model: modelDraft.trim() })"
      />
    </SettingRow>

    <SettingRow :label="t('getMyTools.maxLabel')" :hint="t('getMyTools.maxHint')">
      <NInputNumber
        :value="settings.max"
        :min="1"
        :max="5"
        :disabled="!loaded || !canEdit"
        size="small"
        class="getmytools-input"
        :aria-label="t('getMyTools.maxLabel')"
        data-testid="getmytools-max"
        @update:value="(value: number | null) => value && save({ max: value })"
      />
    </SettingRow>
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.getmytools-settings {
  margin-bottom: 16px;
  padding-bottom: calc(16px * var(--spacing-scale, 1));
  border-bottom: var(--border-width, 1px) solid $border-light;
}

.section-title {
  margin: 0 0 6px;
  font-size: calc(var(--font-size-base, 14px) * 15 / 14);
  font-weight: 600;
  color: $text-primary;
}

.section-hint {
  margin: 0 0 12px;
  color: $text-secondary;
  font-size: calc(var(--font-size-base, 14px) * 13 / 14);
}

.getmytools-control {
  display: flex;
  align-items: center;
  gap: 10px;
}

.getmytools-state {
  color: $text-secondary;
  font-size: 13px;
}

.getmytools-input {
  width: 200px;
}
</style>
