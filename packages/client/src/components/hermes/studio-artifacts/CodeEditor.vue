<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as monaco from 'monaco-editor'
import { useTheme } from '@/composables/useTheme'
import { editorTheme } from '@/styles/theme-integrations'

/** A small Monaco editor for one string. Load it lazily: Monaco is large. */
const props = defineProps<{ modelValue: string; language: string; label: string }>()
const emit = defineEmits<{ 'update:modelValue': [text: string]; save: [] }>()

;(self as any).MonacoEnvironment = {
  getWorker: () => new Worker(new URL('monaco-editor/esm/vs/editor/editor.worker.js', import.meta.url), { type: 'module' }),
}

// Highlighting only: the language helpers need their own large workers.
monaco.typescript.javascriptDefaults.setModeConfiguration({})
monaco.json.jsonDefaults.setModeConfiguration({ tokens: true, colors: false })

const host = ref<HTMLElement | null>(null)
let editor: monaco.editor.IStandaloneCodeEditor | null = null
const { isDark, customization } = useTheme()

function applyTheme() {
  monaco.editor.defineTheme('studio', editorTheme(customization.value, isDark.value))
  monaco.editor.setTheme('studio')
}
watch([isDark, customization], applyTheme)

onMounted(() => {
  if (!host.value) return
  editor = monaco.editor.create(host.value, {
    value: props.modelValue,
    language: props.language,
    ariaLabel: props.label,
    minimap: { enabled: false },
    fontSize: 12,
    tabSize: 2,
    wordWrap: 'on',
    lineNumbersMinChars: 3,
    scrollBeyondLastLine: false,
    automaticLayout: true,
    fixedOverflowWidgets: true,
    // Studio's own checks judge the code when it is saved.
    renderValidationDecorations: 'off',
    colorDecorators: false,
  })
  applyTheme()
  editor.onDidChangeModelContent(() => emit('update:modelValue', editor!.getValue()))
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => emit('save'))
})

watch(() => props.modelValue, text => { if (editor && text !== editor.getValue()) editor.setValue(text) })
onBeforeUnmount(() => { editor?.getModel()?.dispose(); editor?.dispose(); editor = null })
</script>

<template>
  <div ref="host" class="artifact-code-editor" />
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.artifact-code-editor {
  flex: 1;
  min-height: 240px;
  overflow: hidden;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 8px);
}
</style>
