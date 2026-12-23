import { createApp, defineComponent, h } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { NConfigProvider, NDialogProvider, NMessageProvider } from 'naive-ui'
import MessageItem from '../../../packages/client/src/components/hermes/chat/MessageItem.vue'
import ArtifactPane from '../../../packages/client/src/components/hermes/studio-artifacts/ArtifactPane.vue'
import { i18nReady } from '../../../packages/client/src/i18n'
import '../../../packages/client/src/styles/global.scss'

// A chat's tool call that made an artifact, and the side panel it opens; the API is mocked by the spec.
const sent: string[] = []
;(window as any).artifactPaneFixture = { sent, open: (_id: string) => {} }
const message = {
  id: 'm1', role: 'tool', timestamp: 1, content: '', toolName: 'mcp_ekko_studio_ekko_studio_use_artifacts', toolStatus: 'done',
  toolArgs: { action: 'create', arguments: { type: 'dashboard', title: 'House GPUs' } },
  toolResult: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ id: 'a_dash000001', type: 'dashboard', title: 'House GPUs', link: '/artifacts?open=a_dash000001', versions: 1, checks: ['all passed'] }) }] }),
}
// The same module URL MessageItem imports, so both use one store definition.
const { useToolPanelStore } = await import(/* @vite-ignore */ '/src/stores/hermes/tool-panel.ts')
// The aside is a flex row, like the chat's own side panel.
const Shell = defineComponent(() => {
  const panel = useToolPanelStore()
  ;(window as any).artifactPaneFixture.open = (id: string) => panel.openArtifact(id)
  return () => h('main', { style: { height: '100vh', display: 'flex' } }, [
    h('section', { style: { flex: 1, padding: '16px' } }, [h(MessageItem, { message: message as any })]),
    panel.artifact
      ? h('aside', { style: { display: 'flex', width: '560px', borderLeft: '1px solid #ddd' } }, [h(ArtifactPane, {
          id: panel.artifact.id, rev: panel.artifact.rev,
          onClose: () => panel.closeArtifact(), onSend: (text: string) => { sent.push(text) },
        })])
      : null,
  ])
})
const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: Shell }, { path: '/artifacts', name: 'artifacts', component: { render: () => h('p', 'page') } }] })
const app = createApp({
  render: () => h(NConfigProvider, { theme: null }, { default: () => h(NMessageProvider, {}, { default: () => h(NDialogProvider, {}, { default: () => h(Shell) }) }) }),
})
app.use(createPinia()); app.use(router); app.use(await i18nReady)
await router.push('/')
app.mount('#app')
