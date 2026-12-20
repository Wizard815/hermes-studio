<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { NInput, NInputNumber, NRadioButton, NRadioGroup, NSwitch, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { isStoredSuperAdmin } from '@/api/client'
import { fetchGetMyTools, saveGetMyTools, type GetMyToolsSettings } from '@/api/studio/tool-load'
import { useProfilesStore } from '@/stores/hermes/profiles'
import SettingRow from './SettingRow.vue'

/**
 * Settings → Tools → getmytools for this profile (config.yaml `tools.getmytools`,
 * docs/getmytools.md): on, full or lite, the picker or ranker models, tools per
 * ask. `/getmytools` in a chat flips the same switch.
 */
const { t } = useI18n()
const message = useMessage()
const profiles = useProfilesStore()
const canEdit = isStoredSuperAdmin()
const profile = computed(() => profiles.activeProfileName || 'default')
const settings = ref<GetMyToolsSettings>({ enabled: false, model: '', max: 3, mode: 'full', rankerModel: '', rankerUrl: '', rankerCheck: '', rankerKeyEnv: '' })
const modelDraft = ref('')
const rankerDraft = ref('')
const rankerUrlDraft = ref('')
const checkDraft = ref('')
const loaded = ref(false)
const saving = ref(false)

async function load() {
  loaded.value = false
  try {
    settings.value = await fetchGetMyTools(profile.value)
    modelDraft.value = settings.value.model
    rankerDraft.value = settings.value.rankerModel
    rankerUrlDraft.value = settings.value.rankerUrl
    checkDraft.value = settings.value.rankerCheck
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

    <SettingRow :label="t('getMyTools.kindLabel')" :hint="t('getMyTools.kindHint')">
      <NRadioGroup
        :value="settings.mode"
        size="small"
        :disabled="!loaded || saving || !canEdit"
        :aria-label="t('getMyTools.kindLabel')"
        data-testid="getmytools-kind"
        @update:value="(mode: 'full' | 'lite') => save({ mode })"
      >
        <NRadioButton value="full" data-testid="getmytools-kind-full">{{ t('getMyTools.kindFull') }}</NRadioButton>
        <NRadioButton value="lite" data-testid="getmytools-kind-lite">{{ t('getMyTools.kindLite') }}</NRadioButton>
      </NRadioGroup>
    </SettingRow>

    <template v-if="settings.mode === 'lite'">
      <p v-if="!settings.rankerModel" class="section-hint" role="status">{{ t('getMyTools.rankerMissing') }}</p>
      <SettingRow :label="t('getMyTools.rankerLabel')" :hint="t('getMyTools.rankerHint')">
        <NInput
          v-model:value="rankerDraft"
          :placeholder="t('getMyTools.rankerPlaceholder')"
          :disabled="!loaded || !canEdit"
          size="small"
          class="getmytools-input"
          :aria-label="t('getMyTools.rankerLabel')"
          data-testid="getmytools-ranker"
          @blur="rankerDraft.trim() !== settings.rankerModel && save({ rankerModel: rankerDraft.trim() })"
        />
      </SettingRow>
      <SettingRow :label="t('getMyTools.rankerUrlLabel')" :hint="t('getMyTools.rankerUrlHint')">
        <NInput
          v-model:value="rankerUrlDraft"
          :placeholder="t('getMyTools.rankerUrlPlaceholder')"
          :disabled="!loaded || !canEdit"
          size="small"
          class="getmytools-input"
          :aria-label="t('getMyTools.rankerUrlLabel')"
          data-testid="getmytools-ranker-url"
          @blur="rankerUrlDraft.trim() !== settings.rankerUrl && save({ rankerUrl: rankerUrlDraft.trim() })"
        />
      </SettingRow>
      <SettingRow :label="t('getMyTools.checkLabel')" :hint="t('getMyTools.checkHint')">
        <NInput
          v-model:value="checkDraft"
          :placeholder="t('getMyTools.checkPlaceholder')"
          :disabled="!loaded || !canEdit"
          size="small"
          class="getmytools-input"
          :aria-label="t('getMyTools.checkLabel')"
          data-testid="getmytools-check"
          @blur="checkDraft.trim() !== settings.rankerCheck && save({ rankerCheck: checkDraft.trim() })"
        />
      </SettingRow>
    </template>

    <SettingRow v-else :label="t('getMyTools.modelLabel')" :hint="t('getMyTools.modelHint')">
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
