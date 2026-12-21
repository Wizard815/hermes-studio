// Where Wizard's own desktop builds come from. This fork must never update
// itself or download its Hermes runtime from upstream Ekko's servers: that
// would replace the fork with stock Ekko and stock Hermes Agent.
//
// Desktop releases are GitHub releases on the fork (`desktop-v<version>`,
// marked latest); the Hermes runtime for each build is a separate release
// (`runtime-<hermes commit>`), named in the packaged runtime-release.json.
// .github/workflows/desktop-house.yml publishes both.

export const HOUSE_RELEASE_REPO = 'Wizard815/hermes-studio'

/** electron-updater generic feed: latest*.yml and installers of the latest desktop release. */
export const HOUSE_UPDATE_FEED = `https://github.com/${HOUSE_RELEASE_REPO}/releases/latest/download`

/** Runtime asset URL template ({tag}, {asset}); used for both download buttons. */
export const HOUSE_RUNTIME_URL_TEMPLATE = `https://github.com/${HOUSE_RELEASE_REPO}/releases/download/{tag}/{asset}`

const UPSTREAM_HOSTS = ['download.ekkolearnai.com', 'ekkostudio.xyz', 'api.ekkostudio.xyz']

/** True for upstream Ekko download and update addresses, which this fork must not use. */
export function isUpstreamReleaseUrl(value: string): boolean {
  let url: URL
  try { url = new URL(value) } catch { return false }
  const host = url.hostname.toLowerCase()
  if (UPSTREAM_HOSTS.includes(host)) return true
  return host === 'github.com' && url.pathname.toLowerCase().startsWith('/ekkolearnai/')
}
