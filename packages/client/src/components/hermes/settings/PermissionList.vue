<script setup lang="ts">
import { computed } from 'vue'
import { NSwitch, NTag } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import type { PermissionDefinition } from '@/api/studio/access'

/** The permission switches of a group or of the defaults (docs/accounts.md). `inherited` ones are on for everyone, so a group can't turn them off. */
const props = defineProps<{ permissions: PermissionDefinition[]; value: string[]; inherited?: string[]; readonly?: boolean }>()
const emit = defineEmits<{ 'update:value': [value: string[]] }>()
const { t } = useI18n()

const categories = computed(() => [...new Set(props.permissions.map(item => item.category))]
  .map(key => ({ key, items: props.permissions.filter(item => item.category === key) })))
const inherited = (key: string) => props.inherited?.includes(key) ?? false
const set = (key: string, on: boolean) => emit('update:value', on ? [...props.value, key] : props.value.filter(item => item !== key))
</script>

<template>
  <div class="permission-list">
    <section v-for="category in categories" :key="category.key">
      <h4>{{ t(`access.categories.${category.key}`) }}</h4>
      <div v-for="item in category.items" :key="item.key" class="permission">
        <div class="permission-text">
          <span>
            {{ t(`access.items.${item.key}`) }}
            <NTag v-if="item.risk" size="tiny" type="warning" :bordered="false">{{ t('access.risk') }}</NTag>
          </span>
          <small v-if="item.risk">{{ t(`access.hints.${item.key}`) }}</small>
          <small v-if="inherited(item.key)">{{ t('access.fromDefaults') }}</small>
        </div>
        <NSwitch
          v-if="!readonly"
          size="small"
          :value="inherited(item.key) || value.includes(item.key)"
          :disabled="inherited(item.key)"
          :aria-label="t(`access.items.${item.key}`)"
          @update:value="set(item.key, $event)"
        />
      </div>
    </section>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

h4 {
  margin: 16px 0 4px;
  color: $text-muted;
  font-weight: 600;
}

.permission {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: calc(8px * var(--spacing-scale, 1)) 0;
  border-bottom: var(--border-width, 1px) solid $border-light;
}

.permission-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: $text-primary;
}

small {
  color: $text-muted;
}
</style>
