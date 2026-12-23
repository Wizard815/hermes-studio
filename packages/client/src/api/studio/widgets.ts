import { request } from '../client'
import type { PhoneWidget, WidgetDraft, WidgetSpec, WidgetTemplate } from '../../../../shared/widgets'

/** Home screen widgets for Studio Own (docs/widgets.md). */
const base = '/api/studio/widgets'

export interface WidgetsHouse { feeds: string[]; haEntities: boolean; haActions: string[]; links: Array<{ name: string; about: string }> }
export interface WidgetsStatus { widgets: WidgetSpec[]; templates: WidgetTemplate[]; modelReady: boolean; house?: WidgetsHouse }

export const fetchWidgets = () => request<WidgetsStatus>(base)
export const previewWidgets = () => request<{ widgets: PhoneWidget[] }>(`${base}/preview`)
export const createWidget = (widget: WidgetDraft) =>
  request<{ widget: WidgetSpec }>(base, { method: 'POST', body: JSON.stringify({ widget }) })
export const updateWidget = (id: string, widget: WidgetDraft) =>
  request<{ widget: WidgetSpec }>(`${base}/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ widget }) })
export const deleteWidget = (id: string) =>
  request<{ removed: true }>(`${base}/${encodeURIComponent(id)}`, { method: 'DELETE' })
export const makeWidget = (description: string, start?: WidgetDraft, earlier?: string[]) =>
  request<{ widget: WidgetDraft }>(`${base}/make`, { method: 'POST', body: JSON.stringify({ description, start, earlier }) })
