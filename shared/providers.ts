import { isObject } from './is-object.ts'

/** Status key the providers extension publishes its report under. */
export const PROVIDERS_STATUS_KEY = 'pi-livecraft.providers'

/** Where Pi resolves a provider's credential from; mirrors Pi's public `AuthStatus.source`. */
export type ProviderAuthSource =
  | 'stored'
  | 'runtime'
  | 'environment'
  | 'fallback'
  | 'models_json_key'
  | 'models_json_command'

const authSources: ReadonlySet<string> = new Set<ProviderAuthSource>([
  'stored',
  'runtime',
  'environment',
  'fallback',
  'models_json_key',
  'models_json_command',
])

/** One provider known to Pi's model registry. Never carries a credential. */
export interface ProviderInfo {
  id: string
  name: string
  /** Pi can resolve a credential for this provider. */
  configured: boolean
  authSource?: ProviderAuthSource
  /** Pi's short description of the credential, such as an environment variable name. */
  authLabel?: string
  /** The credential is an OAuth (subscription) login rather than an API key. */
  oauth: boolean
  modelCount: number
}

export interface ProvidersReport {
  protocol: 'pi-livecraft.providers'
  version: 1
  refreshedAt: number
  providers: ProviderInfo[]
}

/** What `GET /api/providers` returns: the newest report from any session. */
export interface ProvidersSnapshot {
  providers: ProviderInfo[]
  refreshedAt?: number
  refreshing: boolean
  /** False when no Pi session runs, so a refresh cannot be answered. */
  sessionsAvailable: boolean
}

const maxProviders = 200

/**
 * Provider ids reach a shell command line (`pi auth login <id>` typed into a terminal), so only
 * plain identifier characters are accepted.
 */
export function isProviderId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value)
}

/** Validates the extension's status payload; null when it is not a version 1 providers report. */
export function parseProvidersReport(value: unknown): ProvidersReport | null {
  if (
    !isObject(value) || value.protocol !== 'pi-livecraft.providers' || value.version !== 1
    || typeof value.refreshedAt !== 'number' || !Array.isArray(value.providers)
  ) return null
  const providers: ProviderInfo[] = []
  for (const entry of value.providers.slice(0, maxProviders)) {
    if (!isObject(entry) || !isProviderId(entry.id)) continue
    const provider: ProviderInfo = {
      id: entry.id,
      name: typeof entry.name === 'string' && entry.name.trim()
        ? entry.name.trim().slice(0, 80)
        : entry.id,
      configured: entry.configured === true,
      oauth: entry.oauth === true,
      modelCount: typeof entry.modelCount === 'number' && Number.isFinite(entry.modelCount)
        ? Math.max(0, Math.floor(entry.modelCount))
        : 0,
    }
    if (typeof entry.authSource === 'string' && authSources.has(entry.authSource))
      provider.authSource = entry.authSource as ProviderAuthSource
    if (typeof entry.authLabel === 'string' && entry.authLabel.trim())
      provider.authLabel = entry.authLabel.trim().slice(0, 120)
    providers.push(provider)
  }
  return { protocol: value.protocol, version: 1, refreshedAt: value.refreshedAt, providers }
}
