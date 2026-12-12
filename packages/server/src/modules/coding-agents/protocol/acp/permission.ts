import type { ApprovalChoice, ToolApproval } from '../../../studio/public/agent-approvals'
import type { AgentApprovalChoice, AgentApprovalRequest } from '../../services/runtime/run-manager'
import { acpAction } from '../../services/approval-policy'

/** Ask Studio about an ACP `session/request_permission` (the agent decides when to ask). */
export type AcpAsk = (request: AgentApprovalRequest) => Promise<AgentApprovalChoice>

function toolText(toolCall: any): { title: string; command: string; key: string } {
  const raw = toolCall?.rawInput && typeof toolCall.rawInput === 'object' ? toolCall.rawInput : {}
  const command = String(raw.command ?? raw.cmd ?? raw.file_path ?? raw.path ?? raw.filePath ?? raw.url ?? '')
    || (Array.isArray(toolCall?.locations) ? toolCall.locations.map((item: any) => item?.path).filter(Boolean).join(', ') : '')
  const title = String(toolCall?.title || toolCall?.kind || 'a tool')
  const executable = typeof raw.command === 'string' ? raw.command.trim().split(/\s+/)[0] || '' : ''
  return { title, command, key: `${toolCall?.kind || 'tool'}${executable ? `:${executable}` : ''}` }
}

/**
 * The ACP result for a permission request: Studio's answer picks the agent's
 * own option. "For this chat" is remembered by Studio, so the agent is only
 * told "once" and keeps no rule of its own.
 */
export async function answerAcpPermission(params: any, agentName: string, ask: AcpAsk): Promise<any> {
  const options: any[] = Array.isArray(params?.options) ? params.options : []
  const tool = toolText(params?.toolCall)
  const choice = await ask({
    action: acpAction(params?.toolCall),
    key: tool.key,
    title: `${agentName} wants to ${tool.title}`,
    description: tool.title,
    ...(tool.command ? { command: tool.command.slice(0, 4000) } : {}),
  })
  const kinds = choice === 'deny' ? ['reject_once', 'reject_always'] : ['allow_once', 'allow_always']
  const option = kinds.map(kind => options.find(entry => entry?.kind === kind)).find(Boolean)
  return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } }
}


export type RequestToolApproval = (request: ToolApproval) => Promise<ApprovalChoice>

export async function requestAcpPermission(
  name: string, tool: any, options: any[], approve?: RequestToolApproval,
): Promise<string | null> {
  if (!approve || !Array.isArray(options) || options.some(value => typeof value?.optionId !== 'string' || !value.optionId) ||
      new Set(options.map(value => value.optionId)).size !== options.length) return null
  const id = (kind: string) => options.find(value => value?.kind === kind && typeof value.optionId === 'string')?.optionId
  const once = id('allow_once'), always = id('allow_always'), deny = id('reject_once')
  if (!once && !always) return deny || null
  const title = String(tool?.title || name)
  const raw = tool?.rawInput
  const details = typeof raw === 'string' ? raw : JSON.stringify(raw ?? tool?.locations ?? title)
  const choice = await approve({
    title, description: details.slice(0, 16000), command: title,
    // A display title or an elided input is insufficient to identify an operation.
    operation: raw != null && details.length <= 16000 ? [tool?.kind, title, raw, tool?.locations] : undefined,
    allowOnce: !!once, allowAlways: !!always,
  })
  if (choice === 'always') return always || null
  if (choice === 'once' || choice === 'session') return once || null
  return deny || null
}
