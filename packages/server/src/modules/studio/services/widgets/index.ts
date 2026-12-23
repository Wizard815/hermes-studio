import { WidgetsService, type WidgetsDeps } from './service'

export { WidgetsService, widgetModelEndpoint, dayKey, noteLines } from './service'
export { WidgetsFile, WidgetsError } from './store'
export { AllGlanceRest } from './allglance'

/** Process-wide service; bootstrap/widgets.ts sets it up. */
let service: WidgetsService | null = null

export function configureWidgets(deps: WidgetsDeps): WidgetsService {
  service = new WidgetsService(deps)
  return service
}

export function getWidgets(): WidgetsService {
  if (!service) throw Object.assign(new Error('Widgets are not set up'), { status: 503 })
  return service
}

export function closeWidgets(): void { service = null }
