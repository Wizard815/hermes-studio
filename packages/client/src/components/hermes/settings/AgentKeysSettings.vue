<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { NButton, NInput, NSelect, useDialog, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import {
  addAgentKey, declineAgentKeyRequest, fetchAgentKeys, fillAgentKeyRequest, removeAgentKey, revokeAgentKeyGrant, updateAgentKey,
  type AgentKey, type AgentKeyInput, type AgentKeyList, type AgentKeyRequest, type KeyAllow,
} from '@/api/studio/agent-keys'
import SettingRow from './SettingRow.vue'

/** Settings → Keys (docs/agent-keys.md): keys go in here, never come back out. */
const { t } = useI18n()
const message = useMessage()
const dialog = useDialog()
const data = ref<AgentKeyList | null>(null)
const busy = ref(false)
const editing = ref<string | null>(null)

interface Draft { name: string; value: string; note: string; hosts: string; injectKind: string; injectName: string; allow: KeyAllow }
const blank = (): Draft => ({ name: '', value: '', note: '', hosts: '', injectKind: 'bearer', injectName: '', allow: 'ask' })
const draft = reactive<Draft>(blank())
const editDraft = reactive<Draft>(blank())
const fills = reactive<Record<string, Draft>>({})

const allowOptions = computed(() => (['ask', 'always', 'never'] as const).map(value => ({ value, label: t(`agentKeys.allowOptions.${value}`) })))
const injectOptions = computed(() => (['bearer', 'basic', 'header', 'query'] as const).map(value => ({ value, label: t(`agentKeys.injectOptions.${value}`) })))

async function load() {
  try {
    const next = await fetchAgentKeys()
    for (const request of next.requests) fills[request.id] ??= { ...blank(), name: request.name }
    data.value = next
    // Drafts of requests that are gone (filled or declined) go after the list no longer shows them.
    for (const id of Object.keys(fills)) if (!next.requests.some(request => request.id === id)) delete fills[id]
  } catch {
    message.error(t('agentKeys.loadFailed'))
  }
}
onMounted(load)

function input(d: Draft): AgentKeyInput {
  const inject = d.injectKind === 'header' || d.injectKind === 'query' ? `${d.injectKind}:${d.injectName.trim()}` : d.injectKind
  return {
    name: d.name.trim(), note: d.note.trim(), allow: d.allow, inject,
    hosts: d.hosts.split(/[\s,]+/).map(host => host.trim()).filter(Boolean),
    ...(d.value ? { value: d.value } : {}),
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function run(work: () => Promise<unknown>, done: string) {
  busy.value = true
  try {
    await work()
    message.success(done)
    await load()
  } catch (error) {
    message.error(t('agentKeys.saveFailed', { error: errorText(error) }))
  } finally {
    busy.value = false
  }
}

function add() {
  const name = draft.name.trim().toUpperCase()
  void run(async () => {
    await addAgentKey(input(draft))
    Object.assign(draft, blank())
  }, t('agentKeys.saved', { name }))
}

function fill(request: AgentKeyRequest) {
  const d = fills[request.id]
  void run(async () => {
    await fillAgentKeyRequest(request.id, { ...input(d), name: undefined, note: d.note.trim() || undefined })
  }, t('agentKeys.saved', { name: request.name }))
}

function decline(request: AgentKeyRequest) {
  void run(() => declineAgentKeyRequest(request.id), t('agentKeys.declined', { name: request.name }))
}

function startEdit(key: AgentKey) {
  editing.value = key.id
  const [kind, ...rest] = key.inject.split(':')
  Object.assign(editDraft, { name: key.name, value: '', note: key.note, hosts: key.hosts.join('\n'), injectKind: kind, injectName: rest.join(':'), allow: key.allow })
}

function saveEdit(key: AgentKey) {
  void run(async () => {
    const { name: _name, ...rest } = input(editDraft)
    await updateAgentKey(key.id, rest)
    editing.value = null
  }, t('agentKeys.saved', { name: key.name }))
}

function remove(key: AgentKey) {
  dialog.warning({
    title: t('agentKeys.remove'),
    content: t('agentKeys.removeConfirm', { name: key.name }),
    positiveText: t('agentKeys.remove'),
    negativeText: t('agentKeys.cancel'),
    onPositiveClick: () => run(() => removeAgentKey(key.id), t('agentKeys.removed', { name: key.name })),
  })
}

function takeBack(key: AgentKey, sessionId: string) {
  void run(() => revokeAgentKeyGrant(key.id, sessionId), t('agentKeys.takenBack', { name: key.name }))
}

const grantsFor = (key: AgentKey) => (data.value?.grants || []).filter(grant => grant.key_id === key.id)
const when = (ms?: number) => (ms ? new Date(ms).toLocaleString() : '')
const fromText = (from: string) => from.replace(/^chat:/, '').replace(/^client:/, '')
</script>

<template>
  <section class="settings-section agent-keys-settings" data-testid="agent-keys-settings">
    <h3 class="section-title">{{ t('agentKeys.title') }}</h3>
    <p class="section-hint">{{ t('agentKeys.description') }}</p>

    <template v-if="data">
      <template v-if="data.requests.length">
        <h4 class="sub-title">{{ t('agentKeys.requestsTitle') }}</h4>
        <p class="section-hint">{{ t('agentKeys.requestsHint') }}</p>
        <div v-for="request in data.requests" :key="request.id" class="key-card" data-theme-surface="card" :data-testid="`agent-key-request-${request.name}`">
          <div class="key-head">
            <code class="key-name">{{ request.name }}</code>
            <span class="key-meta">{{ t('agentKeys.requestFrom', { from: fromText(request.from) }) }} · {{ when(request.created_at) }}</span>
          </div>
          <p v-if="request.why || request.where" class="key-why">{{ [request.why, request.where].filter(Boolean).join(' · ') }}</p>
          <SettingRow :label="t('agentKeys.value')" :hint="t('agentKeys.valueHint')">
            <NInput v-model:value="fills[request.id].value" type="password" show-password-on="click" size="small" class="key-field"
              :input-props="{ autocomplete: 'off', 'aria-label': t('agentKeys.value') }" :data-testid="`agent-key-fill-${request.name}`" />
          </SettingRow>
          <SettingRow :label="t('agentKeys.hosts')" :hint="t('agentKeys.hostsHint')">
            <NInput v-model:value="fills[request.id].hosts" type="textarea" :autosize="{ minRows: 1, maxRows: 4 }" size="small" class="key-field" />
          </SettingRow>
          <SettingRow :label="t('agentKeys.allow')" :hint="t(`agentKeys.allowHint.${fills[request.id].allow}`)">
            <NSelect v-model:value="fills[request.id].allow" :options="allowOptions" size="small" class="key-field" />
          </SettingRow>
          <div class="key-actions">
            <NButton size="small" :disabled="busy" @click="decline(request)">{{ t('agentKeys.decline') }}</NButton>
            <NButton size="small" type="primary" :disabled="busy || !fills[request.id].value" :data-testid="`agent-key-save-${request.name}`" @click="fill(request)">{{ t('agentKeys.fill') }}</NButton>
          </div>
        </div>
      </template>

      <h4 class="sub-title">{{ t('agentKeys.keysTitle') }}</h4>
      <p v-if="!data.keys.length" class="section-hint">{{ t('agentKeys.empty') }}</p>
      <div v-for="key in data.keys" :key="key.id" class="key-card" data-theme-surface="card" :data-testid="`agent-key-${key.name}`">
        <div class="key-head">
          <code class="key-name">{{ key.name }}</code>
          <span class="key-badge">{{ t(`agentKeys.allowOptions.${key.allow}`) }}</span>
          <span class="key-meta">{{ key.uses ? t('agentKeys.used', { n: key.uses, when: when(key.used_at) }) : t('agentKeys.neverUsed') }}</span>
        </div>
        <p v-if="key.note" class="key-why">{{ key.note }}</p>
        <p class="key-why">{{ t('agentKeys.hosts') }}: {{ key.hosts.join(', ') || '—' }}</p>
        <div v-if="grantsFor(key).length" class="key-grants">
          <span class="key-meta">{{ t('agentKeys.chats') }}:</span>
          <span v-for="grant in grantsFor(key)" :key="grant.session_id" class="key-grant">
            <code>{{ grant.session_id }}</code>
            <NButton text size="tiny" :disabled="busy" @click="takeBack(key, grant.session_id)">{{ t('agentKeys.takeBack') }}</NButton>
          </span>
        </div>
        <template v-if="editing === key.id">
          <SettingRow :label="t('agentKeys.newValue')" :hint="t('agentKeys.valueHint')">
            <NInput v-model:value="editDraft.value" type="password" show-password-on="click" size="small" class="key-field" :input-props="{ autocomplete: 'off', 'aria-label': t('agentKeys.newValue') }" />
          </SettingRow>
          <SettingRow :label="t('agentKeys.note')">
            <NInput v-model:value="editDraft.note" size="small" class="key-field" />
          </SettingRow>
          <SettingRow :label="t('agentKeys.hosts')" :hint="t('agentKeys.hostsHint')">
            <NInput v-model:value="editDraft.hosts" type="textarea" :autosize="{ minRows: 1, maxRows: 4 }" size="small" class="key-field" />
          </SettingRow>
          <SettingRow :label="t('agentKeys.inject')" :hint="t('agentKeys.injectHint')">
            <div class="key-inject">
              <NSelect v-model:value="editDraft.injectKind" :options="injectOptions" size="small" class="key-field-half" />
              <NInput v-if="editDraft.injectKind === 'header' || editDraft.injectKind === 'query'" v-model:value="editDraft.injectName" size="small" class="key-field-half" :placeholder="t('agentKeys.injectName')" />
            </div>
          </SettingRow>
          <SettingRow :label="t('agentKeys.allow')" :hint="t(`agentKeys.allowHint.${editDraft.allow}`)">
            <NSelect v-model:value="editDraft.allow" :options="allowOptions" size="small" class="key-field" />
          </SettingRow>
          <div class="key-actions">
            <NButton size="small" @click="editing = null">{{ t('agentKeys.cancel') }}</NButton>
            <NButton size="small" type="primary" :disabled="busy" @click="saveEdit(key)">{{ t('agentKeys.save') }}</NButton>
          </div>
        </template>
        <div v-else class="key-actions">
          <NButton size="small" :disabled="busy" @click="remove(key)">{{ t('agentKeys.remove') }}</NButton>
          <NButton size="small" :disabled="busy" @click="startEdit(key)">{{ t('agentKeys.edit') }}</NButton>
        </div>
      </div>

      <h4 class="sub-title">{{ t('agentKeys.addTitle') }}</h4>
      <SettingRow :label="t('agentKeys.name')" :hint="t('agentKeys.nameHint')">
        <NInput v-model:value="draft.name" size="small" class="key-field" placeholder="HA_TOKEN" :input-props="{ 'aria-label': t('agentKeys.name') }" data-testid="agent-key-new-name" />
      </SettingRow>
      <SettingRow :label="t('agentKeys.value')" :hint="t('agentKeys.valueHint')">
        <NInput v-model:value="draft.value" type="password" show-password-on="click" size="small" class="key-field" :input-props="{ autocomplete: 'off', 'aria-label': t('agentKeys.value') }" data-testid="agent-key-new-value" />
      </SettingRow>
      <SettingRow :label="t('agentKeys.note')">
        <NInput v-model:value="draft.note" size="small" class="key-field" :placeholder="t('agentKeys.notePlaceholder')" />
      </SettingRow>
      <SettingRow :label="t('agentKeys.hosts')" :hint="t('agentKeys.hostsHint')">
        <NInput v-model:value="draft.hosts" type="textarea" :autosize="{ minRows: 1, maxRows: 4 }" size="small" class="key-field" data-testid="agent-key-new-hosts" />
      </SettingRow>
      <SettingRow :label="t('agentKeys.inject')" :hint="t('agentKeys.injectHint')">
        <div class="key-inject">
          <NSelect v-model:value="draft.injectKind" :options="injectOptions" size="small" class="key-field-half" />
          <NInput v-if="draft.injectKind === 'header' || draft.injectKind === 'query'" v-model:value="draft.injectName" size="small" class="key-field-half" :placeholder="t('agentKeys.injectName')" />
        </div>
      </SettingRow>
      <SettingRow :label="t('agentKeys.allow')" :hint="t(`agentKeys.allowHint.${draft.allow}`)">
        <NSelect v-model:value="draft.allow" :options="allowOptions" size="small" class="key-field" />
      </SettingRow>
      <div class="key-actions">
        <NButton type="primary" :disabled="busy || !draft.name.trim() || !draft.value" data-testid="agent-key-add" @click="add">{{ t('agentKeys.add') }}</NButton>
      </div>
    </template>
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.section-title {
  margin: 0 0 6px;
  font-size: calc(var(--font-size-base, 14px) * 15 / 14);
  font-weight: 600;
  color: $text-primary;
}

.sub-title {
  margin: 20px 0 4px;
  font-size: 14px;
  font-weight: 600;
  color: $text-primary;
}

.section-hint {
  margin: 0 0 10px;
  color: $text-secondary;
  font-size: calc(var(--font-size-base, 14px) * 13 / 14);
}

.key-card {
  background: $bg-card;
  color: $text-primary;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 8px);
  padding: 10px 14px;
  margin: 0 0 10px;
}

.key-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.key-name { font-weight: 600; color: $text-primary; }
.key-badge {
  font-size: 12px;
  color: $text-secondary;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: 10px;
  padding: 0 8px;
}
.key-meta { font-size: 12px; color: $text-muted; }
.key-why { margin: 4px 0; font-size: 13px; color: $text-secondary; }

.key-grants {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 4px 0;
}

.key-grant { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; }

.key-field { width: 320px; }
.key-field-half { width: 156px; }
.key-inject { display: flex; gap: 8px; }

.key-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 8px 0 2px;
}

@media (max-width: 640px) {
  .key-field { width: 100%; }
}
</style>
