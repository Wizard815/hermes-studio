<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { NButton, NSelect, NSwitch, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import {
  fetchAgentSandboxes, fetchSandboxes, saveAgentSandbox, savePlacement,
  type AgentSandboxStatus, type SandboxCapacity, type SandboxPlacement,
} from '@/api/studio/sandbox'
import { listPeers, type StudioPeer } from '@/api/studio/peers'

/**
 * Where new sandboxes go, and Agents work in a sandbox per Hermes profile (docs/sandbox.md).
 * Lives on the Test Lab page next to the Sandboxes card.
 */

const { t } = useI18n()
const toast = useMessage()
const profiles = ref<AgentSandboxStatus[]>([])
const placement = ref<SandboxPlacement>({ where: 'here', kind: 'container' })
const capacity = ref<SandboxCapacity | null>(null)
const peers = ref<StudioPeer[]>([])
/** Workshop is set up on the server (STUDIO_WORKSHOP_URL/KEY): one more place, network off unless a profile turns it on. */
const workshop = ref(false)
const loadError = ref('')
const busy = ref('')

const whereOptions = computed(() => [
  { label: t('sandbox.where.here'), value: 'here' },
  { label: t('sandbox.where.auto'), value: 'auto' },
  ...peers.value.filter(peer => peer.approved).map(peer => ({ label: t('sandbox.where.on', { host: peer.label }), value: peer.label })),
  ...(workshop.value ? [{ label: t('sandbox.where.workshop'), value: 'workshop' }] : []),
])
const keepOptions = computed(() => [1, 3, 7, 14, 30].map(n => ({ label: t('sandbox.agents.keepDays', { n }), value: n })))
/** On Workshop "internet" is the whole network (no proxy there), so the label says so. */
const networkOptions = (where: string) => [
  { label: t('sandbox.network.none'), value: 'none' },
  { label: where === 'workshop' ? t('sandbox.network.workshop') : t('sandbox.network.internet'), value: 'internet' },
]
const kindOptions = computed(() => [
  { label: t('sandbox.kind.container'), value: 'container' },
  { label: t('sandbox.kind.vm'), value: 'vm' },
])

async function load() {
  try {
    const [agents, boxes, paired] = await Promise.all([fetchAgentSandboxes(), fetchSandboxes(), listPeers().catch(() => ({ peers: [] as StudioPeer[] }))])
    profiles.value = agents.profiles
    if (boxes.placement) placement.value = boxes.placement
    capacity.value = boxes.capacity ?? null
    workshop.value = !!boxes.workshop
    peers.value = paired.peers
    loadError.value = ''
  } catch (error) { loadError.value = (error as Error).message }
}

async function place(change: Partial<SandboxPlacement>) {
  busy.value = 'placement'
  try {
    placement.value = (await savePlacement(change)).placement
    toast.success(t('sandbox.where.saved'))
  } catch (error) { toast.error(t('sandbox.agents.saveFailed', { error: (error as Error).message })) } finally { busy.value = '' }
}

async function save(profile: string, change: Partial<AgentSandboxStatus>) {
  busy.value = profile
  try {
    const updated = (await saveAgentSandbox(profile, change)).profiles
    profiles.value = profiles.value.map(item => updated.find(next => next.profile === item.profile) ?? item)
    if (change.enabled !== undefined) toast.success(change.enabled ? t('sandbox.agents.on', { profile: profile === '*' ? t('sandbox.agents.every') : profile }) : t('sandbox.agents.off', { profile: profile === '*' ? t('sandbox.agents.every') : profile }))
  } catch (error) { toast.error(t('sandbox.agents.saveFailed', { error: (error as Error).message })) } finally { busy.value = '' }
}

onMounted(() => { void load() })
</script>

<template>
  <section class="sandbox-agents" data-theme-surface="card" data-testid="sandbox-agents-card">
    <div class="sandbox-head">
      <h3>{{ t('sandbox.agents.title') }}</h3>
      <NButton size="small" secondary @click="load">{{ t('sandbox.refresh') }}</NButton>
    </div>
    <p class="lab-muted">{{ t('sandbox.agents.intro') }}</p>
    <p v-if="loadError" class="lab-error" role="alert">{{ t('sandbox.loadFailed', { error: loadError }) }}</p>

    <div class="sandbox-row" data-testid="sandbox-placement">
      <strong>{{ t('sandbox.where.title') }}</strong>
      <label class="sandbox-field">
        <span>{{ t('sandbox.where.label') }}</span>
        <NSelect size="small" :value="placement.where" :options="whereOptions" :loading="busy === 'placement'" data-testid="sandbox-placement-where" @update:value="(value: string) => place({ where: value })" />
      </label>
      <label class="sandbox-field">
        <span>{{ t('sandbox.kind.label') }}</span>
        <NSelect size="small" :value="placement.kind" :options="kindOptions" data-testid="sandbox-placement-kind" @update:value="(value: 'container' | 'vm') => place({ kind: value })" />
      </label>
    </div>
    <p v-if="capacity?.vm" class="lab-muted" data-testid="sandbox-vm-missing">{{ t('sandbox.kind.vmMissing', { reason: capacity.vm }) }}</p>

    <ul class="lab-list" aria-live="polite">
      <li v-for="item in profiles" :key="item.profile" class="sandbox-item" :data-testid="`sandbox-agents-${item.profile}`">
        <div class="sandbox-main">
          <label class="sandbox-switch">
            <NSwitch size="small" :value="item.enabled" :loading="busy === item.profile" :aria-label="t('sandbox.agents.toggle', { profile: item.profile })" @update:value="(value: boolean) => save(item.profile, { enabled: value })" />
            <strong>{{ item.profile }}</strong>
          </label>
          <span class="lab-badge" :data-state="item.enabled ? 'running' : 'off'">{{ item.enabled ? t('sandbox.agents.inSandbox') : t('sandbox.agents.onHost', { backend: item.backend }) }}</span>
        </div>
        <div class="sandbox-row">
          <label class="sandbox-field">
            <span>{{ t('sandbox.where.label') }}</span>
            <NSelect size="small" :value="item.where" :options="whereOptions" @update:value="(value: string) => save(item.profile, { where: value })" />
          </label>
          <label class="sandbox-field">
            <span>{{ t('sandbox.kind.label') }}</span>
            <NSelect size="small" :value="item.kind" :options="kindOptions" @update:value="(value: 'container' | 'vm') => save(item.profile, { kind: value })" />
          </label>
          <label v-if="item.kind === 'container'" class="sandbox-field">
            <span>{{ t('sandbox.network.label') }}</span>
            <NSelect size="small" :value="item.network" :options="networkOptions(item.where)" :data-testid="`sandbox-agents-network-${item.profile}`" @update:value="(value: 'internet' | 'none') => save(item.profile, { network: value })" />
          </label>
          <label class="sandbox-field">
            <span>{{ t('sandbox.agents.keep') }}</span>
            <NSelect size="small" :value="item.keepDays" :options="keepOptions" :data-testid="`sandbox-agents-keep-${item.profile}`" @update:value="(value: number) => save(item.profile, { keepDays: value })" />
          </label>
        </div>
      </li>
    </ul>
    <p v-if="workshop" class="lab-muted" data-testid="sandbox-agents-workshop-note">{{ t('sandbox.network.workshopNote') }}</p>
    <p class="lab-muted" data-testid="sandbox-agents-keep-note">{{ t('sandbox.agents.keepNote') }}</p>
    <div class="sandbox-row">
      <NButton size="small" secondary :loading="busy === '*'" data-testid="sandbox-agents-all" @click="save('*', { enabled: true })">{{ t('sandbox.agents.allOn') }}</NButton>
      <span class="lab-muted">{{ t('sandbox.agents.newChats') }}</span>
    </div>
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.sandbox-agents {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 14px;
  background: $bg-card;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 8px);
  overflow-wrap: anywhere;
}
.sandbox-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.sandbox-head h3 { margin: 0; }
.lab-muted { margin: 0; font-size: 12px; color: $text-muted; overflow-wrap: anywhere; }
.lab-error { margin: 0; color: $error; }
.lab-list { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; }
.sandbox-item { display: flex; flex-direction: column; gap: 6px; padding: 8px 0; border-top: var(--border-width, 1px) solid $border-light; }
.sandbox-main, .sandbox-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.sandbox-field { display: flex; align-items: center; gap: 6px; min-width: 200px; font-size: 12px; color: $text-secondary; white-space: nowrap; }
.sandbox-field :deep(.n-base-selection) { min-width: 160px; }
.sandbox-switch { display: inline-flex; align-items: center; gap: 8px; }
.lab-badge {
  padding: 0 6px;
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  color: $text-secondary;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: 9px;
  &[data-state="running"] { color: $accent-primary; }
}
</style>
