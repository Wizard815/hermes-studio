<script setup lang="ts">
import { computed, ref } from 'vue'
import { NButton, NInput, NSelect, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { shareArtifact, unshareArtifact } from '@/api/studio/artifacts'
import { getBaseUrlValue } from '@/api/client'
import { copyToClipboard } from '@/utils/clipboard'
import { SHARE_DAYS, type Artifact } from '../../../../../shared/artifacts'

/**
 * The link that opens one artifact without a Studio login (docs/artifacts.md).
 * It shows a copy of one version: newer ones stay private until you press Update.
 */
const props = defineProps<{ artifact: Artifact; base: string }>()
const emit = defineEmits<{ changed: [artifact: Artifact] }>()
const { t } = useI18n()
const toast = useMessage()

const days = ref<number>(30)
const busy = ref(false)
const dayOptions = computed(() => SHARE_DAYS.map(n => ({ value: n, label: t('artifacts.share.days', { n }) })))
const live = computed(() => props.artifact.share && props.artifact.share.expiresAt > Date.now() ? props.artifact.share : null)
const link = computed(() => live.value ? `${props.base || getBaseUrlValue() || window.location.origin}${live.value.path}` : '')
const newest = computed(() => props.artifact.versions.length)
const shown = computed(() => props.artifact.versions.findIndex(v => v.at === live.value?.versionAt) + 1)
const behind = computed(() => !!live.value && props.artifact.versions.at(-1)?.at !== live.value.versionAt)
const until = computed(() => live.value ? new Date(live.value.expiresAt).toLocaleDateString() : '')

async function act(work: () => Promise<{ artifact: Artifact }>, done: string) {
  if (busy.value) return
  busy.value = true
  try {
    emit('changed', (await work()).artifact)
    toast.success(done)
  } catch (error) {
    toast.error(error instanceof Error ? error.message : t('artifacts.actionFailed'))
  } finally { busy.value = false }
}
const make = () => act(() => shareArtifact(props.artifact.id, days.value), t('artifacts.share.made'))
const update = () => act(() => shareArtifact(props.artifact.id, days.value), t('artifacts.share.updated'))
const stop = () => act(() => unshareArtifact(props.artifact.id), t('artifacts.share.stopped'))
async function copy() {
  if (await copyToClipboard(link.value)) toast.success(t('artifacts.share.copied'))
  else toast.error(t('artifacts.share.copyFailed'))
}
</script>

<template>
  <section class="artifact-share" :aria-label="t('artifacts.share.button')" data-testid="artifact-share">
    <template v-if="live">
      <div class="artifact-share__row">
        <NInput class="artifact-share__link" size="small" readonly :value="link" :input-props="{ 'aria-label': t('artifacts.share.link') }" data-testid="artifact-share-link" />
        <NButton size="small" type="primary" data-testid="artifact-share-copy" @click="copy">{{ t('artifacts.share.copy') }}</NButton>
      </div>
      <p class="artifact-share__note" role="status">
        {{ shown ? t('artifacts.share.shows', { n: shown, date: until }) : t('artifacts.share.showsOlder', { date: until }) }}
      </p>
    </template>
    <p v-else class="artifact-share__note">{{ t('artifacts.share.about') }}</p>
    <p v-if="artifact.feed" class="artifact-share__note">{{ t('artifacts.share.feed', { name: artifact.feed }) }}</p>
    <div class="artifact-share__row">
      <NSelect v-if="!live || behind" v-model:value="days" class="artifact-share__days" size="small" :options="dayOptions" :aria-label="t('artifacts.share.howLong')" />
      <NButton v-if="!live" size="small" type="primary" :loading="busy" data-testid="artifact-share-make" @click="make">{{ t('artifacts.share.make') }}</NButton>
      <NButton v-else-if="behind" size="small" :loading="busy" data-testid="artifact-share-update" @click="update">{{ t('artifacts.share.update', { n: newest }) }}</NButton>
      <NButton v-if="live" size="small" :disabled="busy" data-testid="artifact-share-stop" @click="stop">{{ t('artifacts.share.stop') }}</NButton>
    </div>
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.artifact-share {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 8px);
}

.artifact-share__row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.artifact-share__link {
  flex: 1 1 200px;
  min-width: 0;
}

.artifact-share__days {
  width: 130px;
}

.artifact-share__note {
  margin: 0;
  color: $text-muted;
  font-size: 12px;
}
</style>
