import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { config, getWebUiHome } from '../../public/config'
import { getProfileDir, listProfileNames, readConfigYamlForProfile, updateConfigYamlForProfile } from '../../public/profile-config'
import { AGENT_SANDBOX_BACKEND, AgentSandboxService } from './agents'
import { peerService } from '../projects/peers'
import { projectService } from '../projects/service'
import { getSandbox } from './index'
import { SandboxRouter } from './router'
import { WorkshopSandboxes, workshopConfigFromEnv } from './workshop'

/** The agents' entry point: sandboxes here or on a paired Studio (router.ts). */
let router: SandboxRouter | null = null

export function getSandboxRouter(): SandboxRouter {
  const workshop = new WorkshopSandboxes({ config: () => workshopConfigFromEnv() })
  router ??= new SandboxRouter({ home: () => join(getWebUiHome(), 'sandbox'), local: getSandbox(), peers: () => peerService(projectService), workshop: () => workshop })
  return router
}

let agents: AgentSandboxService | null = null

/** Where Studio keeps the backend's files: dist/server/assets after a build, the source tree in development. */
export function agentSandboxPluginSource(): string {
  const candidates = [
    join(__dirname, 'assets', 'hermes-plugins', AGENT_SANDBOX_BACKEND),
    resolve(__dirname, '..', '..', '..', '..', 'assets', 'hermes-plugins', AGENT_SANDBOX_BACKEND),
    join(process.cwd(), 'dist', 'server', 'assets', 'hermes-plugins', AGENT_SANDBOX_BACKEND),
    join(process.cwd(), 'packages', 'server', 'src', 'assets', 'hermes-plugins', AGENT_SANDBOX_BACKEND),
  ]
  return candidates.find(dir => existsSync(join(dir, '__init__.py'))) || candidates[candidates.length - 1]
}

export function getAgentSandboxes(): AgentSandboxService {
  agents ??= new AgentSandboxService({
    profiles: listProfileNames,
    profileDir: getProfileDir,
    readConfig: readConfigYamlForProfile,
    updateConfig: updateConfigYamlForProfile,
    pluginSource: agentSandboxPluginSource,
    studioUrl: () => process.env.STUDIO_SANDBOX_AGENT_URL || `http://127.0.0.1:${config.port}`,
    webUiHome: () => getWebUiHome(),
  })
  return agents
}
