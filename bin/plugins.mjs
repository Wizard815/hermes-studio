import { createHash } from 'node:crypto'

export function pluginToolName(pluginId, toolName) {
  // Escape separators and dots so identifiers stay unambiguous and work with
  // clients that only allow letters, numbers, underscores and hyphens.
  const encode = value => value.replace(/_/g, '_u').replace(/\./g, '_d')
  const plugin = encode(pluginId), tool = encode(toolName)
  const name = `${plugin}__${tool}`
  if (name.length <= 64) return name
  const suffix = createHash('sha256').update(JSON.stringify([pluginId, toolName])).digest('hex').slice(0, 16)
  return `${plugin.slice(0, 22)}__${tool.slice(0, 22)}__${suffix}`
}

/**
 * Managed MCP exposes global plugin tools; each call keeps its authenticated run context.
 * A list can fail before Studio has written this profile's run token (Hermes often
 * starts its MCP servers before the first chat, and the token lasts an hour). Then
 * `retry` checks again every `everyMs` and calls `onChange` once the plugins show up,
 * so the server can send tools/list_changed instead of leaving the chat with none.
 */
export function createPluginTools(request, serverName = 'ekko-studio-plugins', { onChange, everyMs = 15_000 } = {}) {
  let retryTimer = null
  function retry() {
    if (!onChange || retryTimer) return
    retryTimer = setInterval(async () => {
      try {
        const found = await catalog(AbortSignal.timeout(5000))
        clearInterval(retryTimer); retryTimer = null
        if (found.length) onChange()
      } catch { /* still no access: keep checking */ }
    }, everyMs)
    retryTimer.unref?.()
  }
  async function catalog(signal) {
    const snapshot = await request('/api/studio/plugins', { signal })
    return (snapshot.plugins || []).filter(plugin => plugin.status === 'active'
      && (plugin.manifest.mcp?.name || 'ekko-studio-plugins') === serverName).flatMap(plugin => plugin.tools.map(tool => ({
      pluginId: plugin.manifest.id, tool: tool.name,
      definition: {
        name: pluginToolName(plugin.manifest.id, tool.name),
        description: `[${plugin.manifest.name}/${tool.name}] ${tool.description}`,
        inputSchema: tool.inputSchema,
        annotations: { readOnlyHint: tool.readOnly === true, destructiveHint: tool.readOnly !== true },
      },
    })))
  }
  return {
    stop() { if (retryTimer) clearInterval(retryTimer); retryTimer = null },
    async list() {
      try { return (await catalog(AbortSignal.timeout(5000))).map(item => item.definition) }
      catch (error) { process.stderr.write(`Studio plugin discovery: ${error.message}\n`); retry(); return [] }
    },
    async call(name, input, signal) {
      const entry = (await catalog(signal)).find(item => item.definition.name === name)
      if (!entry) throw new Error('Plugin tool is no longer available; refresh tools')
      const { result } = await request(`/api/studio/plugins/${encodeURIComponent(entry.pluginId)}/invoke`, {
        method: 'POST', signal, body: { kind: 'tool', name: entry.tool, input },
      })
      return { isError: !result.ok, content: [{ type: 'text', text: result.content || result.error || JSON.stringify(result.data ?? null) }] }
    },
  }
}
