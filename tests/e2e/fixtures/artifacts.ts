import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { NConfigProvider, NDialogProvider, NMessageProvider } from 'naive-ui'
import ArtifactsView from '../../../packages/client/src/views/hermes/ArtifactsView.vue'
import { i18nReady } from '../../../packages/client/src/i18n'
import '../../../packages/client/src/styles/global.scss'

// Sidebar → Artifacts; the API is mocked by the spec.
const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/artifacts', name: 'artifacts', component: ArtifactsView },
    { path: '/hermes/session/:sessionId', name: 'hermes.session', component: { render: () => h('p', { 'data-testid': 'opened-chat' }, 'chat') } },
  ],
})
;(window as any).__route = () => router.currentRoute.value.fullPath
const app = createApp({
  render: () => h(NConfigProvider, { theme: null }, { default: () => h(NMessageProvider, {}, { default: () => h(NDialogProvider, {}, {
    default: () => h('main', { style: { height: '100vh', display: 'flex' } }, [h(RouterView)]),
  }) }) }),
})
app.use(createPinia()); app.use(router); app.use(await i18nReady)
await router.push('/artifacts')
app.mount('#app')
