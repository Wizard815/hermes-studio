import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { NConfigProvider, NDialogProvider, NMessageProvider, darkTheme } from 'naive-ui'
import ChatNotesModal from '../../../packages/client/src/components/hermes/chat/ChatNotesModal.vue'
import BoardsView from '../../../packages/client/src/views/hermes/BoardsView.vue'
import { i18nReady } from '../../../packages/client/src/i18n'
import '../../../packages/client/src/styles/global.scss'

// The chat menu's Chat notes box and the Boards page; the API is mocked by the spec.
const which = new URLSearchParams(location.search).get('show') || 'notes'
const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/boards', name: 'boards', component: BoardsView },
    { path: '/hermes/session/:sessionId', name: 'hermes.session', component: { render: () => h('p', { 'data-testid': 'opened-chat' }, 'chat') } },
  ],
})
;(window as any).__route = () => router.currentRoute.value.fullPath
const pinia = createPinia()
const app = createApp({
  render: () => h(NConfigProvider, { theme: which === 'board' ? null : darkTheme }, { default: () => h(NMessageProvider, {}, { default: () => h(NDialogProvider, {}, {
    default: () => which === 'board'
      ? h('main', { style: { height: '100vh', display: 'flex' } }, [h(RouterView)])
      : h(ChatNotesModal, { show: true, sessionId: 'chat-1' }),
  }) }) }),
})
app.use(pinia); app.use(router); app.use(await i18nReady)
await router.push('/boards')
app.mount('#app')
