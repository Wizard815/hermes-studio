<script setup lang="ts">
import { computed } from 'vue'
import type { Message } from '@/stores/hermes/chat'
import { artifactFromTool, type ArtifactRef } from '@/utils/artifact-tool'
import ArtifactCard from './ArtifactCard.vue'
import MessageItem from './MessageItem.vue'
import ToolRunSummary from './ToolRunSummary.vue'

const props = defineProps<{
  runId: string
  tools: Message[]
}>()

/** Artifacts these calls made or changed, newest version of each: shown even while the group is folded. */
const artifacts = computed(() => {
  const found = new Map<string, ArtifactRef>()
  for (const tool of props.tools) {
    const ref = tool.toolStatus === 'done' ? artifactFromTool(tool.toolName, tool.toolArgs, tool.toolResult) : null
    if (ref) found.set(ref.id, ref)
  }
  return [...found.values()]
})
</script>

<template>
  <ToolRunSummary :run-id="runId" :tools="tools">
    <div class="tool-run-items">
      <MessageItem v-for="tool in tools" :key="tool.id" :message="tool" hide-artifact />
    </div>
  </ToolRunSummary>
  <ArtifactCard v-for="artifact in artifacts" :key="artifact.id" :artifact="artifact" />
</template>

<style scoped lang="scss">
.tool-run-items {
  display: flex;
  flex-direction: column;
  gap: calc(2px * var(--spacing-scale, 1));
  margin-block-start: 4px;
  margin-inline-start: 11px;
  padding: calc(3px * var(--spacing-scale, 1)) calc(4px * var(--spacing-scale, 1)) calc(3px * var(--spacing-scale, 1)) calc(14px * var(--spacing-scale, 1));
  border-inline-start: var(--border-width, 1px) solid rgba(var(--text-primary-rgb), 0.12);
}

</style>
