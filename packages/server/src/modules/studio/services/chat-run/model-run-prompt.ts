import { mkdir, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import { getWebUiHome } from '../../public/config'
import { issueModelRunJwt, type AuthenticatedUser } from '../../public/auth'
import { limitedAccountsOfProfile } from '../../repositories/access-store'

const MODEL_RUN_TOKEN_FILE = '.model-run-token'

function normalizeProfileSegment(profile: string): string {
  const sanitized = String(profile || '').trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'default'
  if (sanitized === '.' || sanitized === '..' || sanitized.length > 128) {
    const err = new Error('Invalid profile')
    ;(err as any).status = 400
    throw err
  }
  return sanitized
}

export function modelRunProfileTokenPath(profile: string): string {
  return join(getWebUiHome(), 'profiles', normalizeProfileSegment(profile), MODEL_RUN_TOKEN_FILE)
}

export async function writeModelRunProfileToken(user: AuthenticatedUser | undefined, profile: string): Promise<void> {
  if (!user) return
  // The file stays behind for whoever runs next in this profile (jobs, messaging), so in one that
  // limited accounts use it must never carry a super administrator's powers (docs/accounts.md).
  const shared = user.role === 'super_admin' && limitedAccountsOfProfile(profile).length > 0
  const token = await issueModelRunJwt(user, shared ? profile : undefined)
  const tokenPath = modelRunProfileTokenPath(profile)
  const mkdirOptions: any = { recursive: true }
  const writeOptions: any = {}
  if (process.platform !== 'win32') {
    mkdirOptions.mode = 0o700
    writeOptions.mode = 0o600
  }
  await mkdir(dirname(tokenPath), mkdirOptions)
  await writeFile(tokenPath, `${token}\n`, writeOptions)
}
