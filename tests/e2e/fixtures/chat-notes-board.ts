import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { NConfigProvider, NDialogProvider, NMessageProvider, darkTheme } from 'naive-ui'
import ChatNotesModal from '../../../packages/client/src/components/hermes/chat/ChatNotesModal.vue'
import ChatBoardModal from '../../../packages/client/src/components/hermes/chat/ChatBoardModal.vue'
import { i18nReady } from '../../../packages/client/src/i18n'
import '../../../packages/client/src/styles/global.scss'

// The chat menu's Chat notes box and the chat list's Chat board; the API is mocked by the spec.
const which = new URLSearchParams(location.search).get('show') || 'notes'
const opened: string[] = []
;(window as any).__opened = opened
const pinia = createPinia()
const app = createApp({
  render: () => h(NConfigProvider, { theme: darkTheme }, { default: () => h(NMessageProvider, {}, { default: () => h(NDialogProvider, {}, {
    default: () => which === 'board'
      ? h(ChatBoardModal, { show: true, onOpen: (id: string) => opened.push(id) })
      : h(ChatNotesModal, { show: true, sessionId: 'chat-1' }),
  }) }) }),
})
app.use(pinia); app.use(await i18nReady)
app.mount('#app')
