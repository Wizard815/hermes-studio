<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NButton, NModal, NSpin, NSwitch, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import {
  fetchChatToolChoices, fetchChatToolsOff, saveChatToolsOff,
  type ChatToolChoice, type ChatToolsOff,
} from '@/api/studio/chat-tools'

/**
 * Composer settings → Connectors (docs/chat-tools.md): an on/off switch for each
 * MCP server and Hermes toolset, for this chat only. Each switch saves at once;
 * the chat picks it up from its next message.
 */
const props = defineProps<{ show: boolean; sessionId: string | null }>()
const emit = defineEmits<{ 'update:show': [value: boolean]; changed: [off: number] }>()
const { t } = useI18n()
const toast = useMessage()

const loading = ref(false)
const loadError = ref('')
const servers = ref<ChatToolChoice[]>([])
const toolsets = ref<ChatToolChoice[]>([])
const off = ref<ChatToolsOff>({ toolsets: [], mcp: [] })
const saving = ref(false)

watch(() => [props.show, props.sessionId] as const, async ([show, id]) => {
  if (!show || !id) return
  loading.value = true
  loadError.value = ''
  try {
    const saved = await fetchChatToolsOff(id)
    off.value = { toolsets: saved.toolsets, mcp: saved.mcp }
    const choices = await fetchChatToolChoices(saved.profile)
    if (choices.error) throw new Error(choices.error)
    servers.value = choices.mcp || []
    toolsets.value = choices.toolsets || []
  } catch (error: any) {
    loadError.value = error?.message || t('chatTools.loadFailed')
  } finally {
    loading.value = false
  }
}, { immediate: true })

const isOn = (kind: keyof ChatToolsOff, name: string) => !off.value[kind].includes(name)
const offCount = computed(() => off.value.toolsets.length + off.value.mcp.length)

async function store(next: ChatToolsOff) {
  const id = props.sessionId
  if (!id) return
  const before = off.value
  off.value = next
  saving.value = true
  try {
    off.value = await saveChatToolsOff(id, next)
    emit('changed', off.value.toolsets.length + off.value.mcp.length)
    toast.success(t('chatTools.saved'))
  } catch (error: any) {
    off.value = before
    toast.error(error?.message || t('chatTools.saveFailed'))
  } finally {
    saving.value = false
  }
}

function toggle(kind: keyof ChatToolsOff, name: string, on: boolean) {
  const list = off.value[kind].filter(item => item !== name)
  if (!on) list.push(name)
  void store({ ...off.value, [kind]: list.sort() })
}

const allOn = () => store({ toolsets: [], mcp: [] })
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    class="chat-connectors-modal"
    :title="t('chatTools.title')"
    :bordered="false"
    data-testid="chat-connectors-modal"
    @update:show="value => emit('update:show', value)"
  >
    <p class="chat-connectors-modal__hint">{{ t('chatTools.hint') }}</p>
    <NSpin :show="loading">
      <p v-if="loadError" class="chat-connectors-modal__error" role="alert">{{ loadError }}</p>
      <template v-else-if="!loading">
        <section class="chat-connectors-modal__group" aria-labelledby="chat-connectors-mcp">
          <h3 id="chat-connectors-mcp">{{ t('chatTools.mcp') }}</h3>
          <p v-if="!servers.length" class="chat-connectors-modal__empty">{{ t('chatTools.noServers') }}</p>
          <div v-for="server in servers" :key="server.name" class="chat-connectors-modal__row" data-testid="chat-connector-mcp">
            <span class="chat-connectors-modal__name">{{ server.name }}</span>
            <span class="chat-connectors-modal__count">{{ t('chatTools.tools', { count: server.tools }, server.tools) }}</span>
            <NSwitch
              :value="isOn('mcp', server.name)"
              :disabled="saving"
              :aria-label="server.name"
              @update:value="(on: boolean) => toggle('mcp', server.name, on)"
            />
          </div>
        </section>
        <section class="chat-connectors-modal__group" aria-labelledby="chat-connectors-toolsets">
          <h3 id="chat-connectors-toolsets">{{ t('chatTools.toolsets') }}</h3>
          <p v-if="!toolsets.length" class="chat-connectors-modal__empty">{{ t('chatTools.noToolsets') }}</p>
          <div v-for="toolset in toolsets" :key="toolset.name" class="chat-connectors-modal__row" data-testid="chat-connector-toolset">
            <span class="chat-connectors-modal__name" :title="toolset.description || undefined">{{ toolset.name }}</span>
            <span class="chat-connectors-modal__count">{{ t('chatTools.tools', { count: toolset.tools }, toolset.tools) }}</span>
            <NSwitch
              :value="isOn('toolsets', toolset.name)"
              :disabled="saving"
              :aria-label="toolset.name"
              @update:value="(on: boolean) => toggle('toolsets', toolset.name, on)"
            />
          </div>
        </section>
      </template>
    </NSpin>
    <template #footer>
      <div class="chat-connectors-modal__footer">
        <span class="chat-connectors-modal__status" role="status">{{ t('chatTools.offCount', { count: offCount }) }}</span>
        <NButton size="small" :disabled="!offCount || saving" data-testid="chat-connectors-all-on" @click="allOn">{{ t('chatTools.allOn') }}</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.chat-connectors-modal__hint,
.chat-connectors-modal__empty,
.chat-connectors-modal__error {
  margin: 0 0 12px;
  color: $text-secondary;
  font-size: 13px;
}

.chat-connectors-modal__group h3 {
  margin: 12px 0 6px;
  font-size: 13px;
  font-weight: 600;
  color: $text-primary;
}

.chat-connectors-modal__row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 36px;
  border-bottom: var(--border-width, 1px) solid $border-light;
}

.chat-connectors-modal__name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}

.chat-connectors-modal__count,
.chat-connectors-modal__status {
  color: $text-muted;
  font-size: 12px;
}

.chat-connectors-modal__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
</style>

<style lang="scss">
.chat-connectors-modal {
  width: min(520px, calc(100vw - 32px));
}
</style>
