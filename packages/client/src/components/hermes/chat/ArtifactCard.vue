<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useToolPanelStore } from '@/stores/hermes/tool-panel'
import type { ArtifactRef } from '@/utils/artifact-tool'

/** Opens an artifact a tool call made or changed, beside the chat. */
defineProps<{ artifact: ArtifactRef }>()

const { t } = useI18n()
const toolPanelStore = useToolPanelStore()
</script>

<template>
  <button
    type="button"
    class="artifact-card"
    :aria-label="t('artifacts.pane.openLabel', { name: artifact.title || t('artifacts.title') })"
    data-testid="artifact-card"
    @click="toolPanelStore.openArtifact(artifact.id)"
  >
    <span class="artifact-card-icon" aria-hidden="true">◧</span>
    <span class="artifact-card-text">
      <strong>{{ artifact.title || t('artifacts.title') }}</strong>
      <span>{{ artifact.versions > 1 ? t('artifacts.versionN', { n: artifact.versions }) : t('artifacts.pane.made') }}</span>
    </span>
    <span class="artifact-card-open">{{ t('artifacts.pane.open') }}</span>
  </button>
</template>

<style scoped lang="scss">
.artifact-card {
  display: flex;
  align-items: center;
  gap: 10px;
  width: min(420px, 100%);
  min-height: 44px;
  margin: 6px 0 2px;
  padding: 8px 12px;
  border: var(--border-width, 1px) solid var(--border-light, currentColor);
  border-radius: var(--radius-component, 8px);
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;

  &:hover {
    border-color: var(--accent-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--accent-primary);
    outline-offset: 2px;
  }
}

.artifact-card-icon {
  font-size: 18px;
  color: var(--accent-primary);
}

.artifact-card-text {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;

  strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  span {
    font-size: 12px;
    opacity: 0.75;
  }
}

.artifact-card-open {
  font-size: 12px;
  color: var(--accent-primary);
}
</style>
