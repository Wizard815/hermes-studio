import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { NConfigProvider, NDialogProvider, NMessageProvider } from 'naive-ui'
import AgentKeysSettings from '../../../packages/client/src/components/hermes/settings/AgentKeysSettings.vue'
import { i18nReady } from '../../../packages/client/src/i18n'
import '../../../packages/client/src/styles/global.scss'

// Settings → Keys (docs/agent-keys.md); the spec mocks the API.
const app = createApp({
  render: () => h(NConfigProvider, {}, { default: () => h(NMessageProvider, {}, { default: () => h(NDialogProvider, {}, {
    default: () => h('main', { style: { padding: '16px', maxWidth: '960px' } }, [h(AgentKeysSettings)]),
  }) }) }),
})
app.use(createPinia()); app.use(await i18nReady)
app.mount('#app')
