import { join } from 'node:path'
import { getWebUiHome } from '../modules/studio/public/config'
import { AgentWorkSettingsFile } from '../modules/studio/services/agent-work/settings'
import { getApprovalAlerts } from '../modules/studio/services/approval-alerts'
import { AllGlanceRest, closeWidgets, configureWidgets, WidgetsFile } from '../modules/studio/services/widgets'

/**
 * Home screen widgets for Studio Own (docs/widgets.md): widgets.json under
 * HERMES_WEB_UI_HOME, ALLGlance from Connections → Agent work, approvals from
 * the approval alerts service, house feeds and Home Assistant from STUDIO_WIDGET_* env (house.ts).
 */
export function startWidgets(): { close: () => void } {
  const agentWork = new AgentWorkSettingsFile(join(getWebUiHome(), 'agent-work', 'settings.json'))
  configureWidgets({
    file: new WidgetsFile(join(getWebUiHome(), 'widgets.json')),
    allglance: new AllGlanceRest(async () => (await agentWork.load()).allglance),
    approvals: userId => {
      try { return getApprovalAlerts().forUser(userId).filter(item => item.answerable) } catch { return [] }
    },
  })
  return { close: closeWidgets }
}
