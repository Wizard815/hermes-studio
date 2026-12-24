import { join } from 'node:path'
import { getWebUiHome } from '../modules/studio/public/config'
import { ArtifactsFile, closeArtifacts, configureArtifacts } from '../modules/studio/services/studio-artifacts'
import { findUserById } from '../modules/studio/public/users'
import { getWidgets } from '../modules/studio/services/widgets'
import { House } from '../modules/studio/services/widgets/house'

/**
 * Artifacts (docs/artifacts.md): artifacts.json under HERMES_WEB_UI_HOME,
 * house feeds from STUDIO_WIDGET_FEEDS (the same ones widgets read), and
 * Add to phone through the widgets service. STUDIO_ARTIFACT_SHARING=off turns
 * every share link off, also the ones already made.
 */
export function startArtifacts(): { close: () => void } {
  const house = new House()
  configureArtifacts({
    file: new ArtifactsFile(join(getWebUiHome(), 'artifacts.json')),
    feeds: () => house.feedNames(),
    feed: name => house.feed(name),
    links: () => house.links().map(link => ({ name: link.name, about: link.about })),
    catalog: () => house.catalog(),
    sharing: () => !/^(?:off|0|false|no)$/i.test((process.env.STUDIO_ARTIFACT_SHARING || '').trim()),
    active: userId => findUserById(userId)?.status === 'active',
    addWidget: (userId, draft) => getWidgets().create(userId, draft),
  })
  return { close: closeArtifacts }
}
