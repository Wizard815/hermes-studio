import { createApp, h } from 'vue'
import { NConfigProvider, NMessageProvider } from 'naive-ui'
import ChatPrsModal from '../../../packages/client/src/components/hermes/chat/ChatPrsModal.vue'
import { i18nReady } from '../../../packages/client/src/i18n'
import '../../../packages/client/src/styles/global.scss'

// The chat menu's Pull requests box; the API is mocked by the spec.
const app = createApp({
  render: () => h(NConfigProvider, {}, { default: () => h(NMessageProvider, {}, { default: () => h(ChatPrsModal, { show: true, sessionId: 'chat-1' }) }) }),
})
app.use(await i18nReady)
app.mount('#app')
