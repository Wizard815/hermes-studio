import { createApp, h, ref } from 'vue'
import { createPinia } from 'pinia'
import { NConfigProvider, NMessageProvider } from 'naive-ui'
import ChatConnectorsModal from '../../../packages/client/src/components/hermes/chat/ChatConnectorsModal.vue'
import { i18nReady } from '../../../packages/client/src/i18n'
import '../../../packages/client/src/styles/global.scss'

// Composer settings → Connectors (docs/chat-tools.md); the API is mocked by the spec.
const show = ref(true)
const changed = ref<number | null>(null)
;(window as any).__changed = () => changed.value
const app = createApp({
  render: () => h(NConfigProvider, {}, { default: () => h(NMessageProvider, {}, {
    default: () => h(ChatConnectorsModal, {
      show: show.value, sessionId: 'chat-1',
      'onUpdate:show': (value: boolean) => { show.value = value },
      onChanged: (count: number) => { changed.value = count },
    }),
  }) }),
})
app.use(createPinia()); app.use(await i18nReady)
app.mount('#app')
