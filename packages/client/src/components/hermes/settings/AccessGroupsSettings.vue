<script setup lang="ts">
import { computed, ref } from 'vue'
import { NButton, NForm, NFormItem, NInput, NModal, NPopconfirm, NSelect, NTabPane, NTabs, NTag, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { deleteAccessGroup, saveAccessGroup, type AccessGroup, type AccessGroupInput, type AccessOverview } from '@/api/studio/access'
import type { ManagedUser } from '@/api/studio/auth'
import PermissionList from './PermissionList.vue'

const props = defineProps<{ access: AccessOverview; users: ManagedUser[]; profiles: string[] }>()
const emit = defineEmits<{ change: [access: AccessOverview] }>()
const { t } = useI18n()
const message = useMessage()

const show = ref(false)
const saving = ref(false)
const editing = ref<number | null>(null)
const form = ref<AccessGroupInput>({ name: '', description: '', permissions: [], members: [], profiles: [] })

const people = computed(() => props.users.filter(user => user.role !== 'super_admin').map(user => ({ label: user.username, value: user.id })))
const profileOptions = computed(() => props.profiles.map(profile => ({ label: profile, value: profile })))
const names = (group: AccessGroup) => people.value.filter(person => group.members.includes(person.value)).map(person => person.label)

function open(group?: AccessGroup) {
  editing.value = group?.id ?? null
  form.value = {
    name: group?.name ?? '',
    description: group?.description ?? '',
    permissions: [...group?.permissions ?? []],
    members: [...group?.members ?? []],
    profiles: [...group?.profiles ?? []],
  }
  show.value = true
}

async function run(action: () => Promise<AccessOverview>) {
  saving.value = true
  try {
    emit('change', await action())
    show.value = false
    message.success(t('common.saved'))
  } catch (error) {
    message.error(error instanceof Error ? error.message : t('common.saveFailed'))
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div>
    <div class="toolbar">
      <span class="muted">{{ access.groups.length ? '' : t('access.noGroups') }}</span>
      <NButton type="primary" @click="open()">{{ t('access.newGroup') }}</NButton>
    </div>
    <div v-for="group in access.groups" :key="group.id" class="group">
      <div class="group-text">
        <strong>{{ group.name }}</strong>
        <span v-if="group.description" class="muted">{{ group.description }}</span>
        <div class="tags">
          <NTag v-for="person in names(group)" :key="person" size="small">{{ person }}</NTag>
          <NTag v-for="profile in group.profiles" :key="profile" size="small" type="info" :bordered="false">{{ profile }}</NTag>
        </div>
      </div>
      <NButton size="small" @click="open(group)">{{ t('common.edit') }}</NButton>
      <NPopconfirm @positive-click="run(() => deleteAccessGroup(group.id))">
        <template #trigger>
          <NButton size="small" type="error" ghost :loading="saving">{{ t('common.delete') }}</NButton>
        </template>
        {{ t('access.deleteConfirm') }}
      </NPopconfirm>
    </div>

    <NModal v-model:show="show" preset="card" class="group-modal" :title="editing === null ? t('access.newGroup') : t('access.editGroup')">
      <NTabs type="line">
        <NTabPane name="people" :tab="t('access.people')">
          <NForm label-placement="top">
            <NFormItem :label="t('access.name')">
              <NInput v-model:value="form.name" :maxlength="60" :input-props="{ 'aria-label': t('access.name') }" />
            </NFormItem>
            <NFormItem :label="t('access.description')">
              <NInput v-model:value="form.description" :maxlength="300" :input-props="{ 'aria-label': t('access.description') }" />
            </NFormItem>
            <NFormItem :label="t('access.groupPeople')">
              <NSelect v-model:value="form.members" multiple filterable :options="people" :placeholder="t('access.groupPeople')" />
            </NFormItem>
            <NFormItem :label="t('access.groupProfiles')" :feedback="t('access.groupProfilesHint')">
              <NSelect v-model:value="form.profiles" multiple filterable :options="profileOptions" :placeholder="t('users.profilesPlaceholder')" />
            </NFormItem>
          </NForm>
        </NTabPane>
        <NTabPane name="permissions" :tab="t('access.permissions')">
          <div class="scroll">
            <PermissionList v-model:value="form.permissions" :permissions="access.permissions" :inherited="access.defaults" />
          </div>
        </NTabPane>
      </NTabs>
      <template #footer>
        <div class="footer">
          <NButton @click="show = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" :disabled="!form.name.trim()" :loading="saving" @click="run(() => saveAccessGroup(editing, form))">{{ t('common.save') }}</NButton>
        </div>
      </template>
    </NModal>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.toolbar,
.group,
.footer {
  display: flex;
  align-items: center;
  gap: 8px;
}

.toolbar {
  justify-content: space-between;
  margin-bottom: 8px;
}

.footer {
  justify-content: flex-end;
}

.group {
  padding: calc(12px * var(--spacing-scale, 1)) 0;
  border-bottom: var(--border-width, 1px) solid $border-light;
}

.group-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  color: $text-primary;
}

.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.muted {
  color: $text-muted;
}

.scroll {
  max-height: 55vh;
  overflow-y: auto;
  padding-right: 8px;
}
</style>

<style lang="scss">
.group-modal {
  width: min(640px, calc(100vw - 24px));
}
</style>
