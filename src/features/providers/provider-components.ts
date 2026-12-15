import type { ComponentType } from 'react'
import type { ProviderInfo } from '../../../shared/providers.ts'
import type { QuotaSnapshot } from '../../../shared/types.ts'
import type { QuotaResetTarget } from '../../api.ts'
import type { BasaltDetailsReader } from './components/basalt/useBasaltDetails.ts'

/** What every provider-specific component receives from the Providers and logins widget. */
export interface ProviderComponentProps {
  provider: ProviderInfo
  /** The shared quota snapshot owned by `App.tsx`; null until the first read. */
  quotas: QuotaSnapshot | null
  /** Current time, ticking once a minute while the page is visible. */
  now: number
  onQuotaRefresh: () => Promise<void>
  onQuotaReset: (target: QuotaResetTarget) => Promise<{ ok: boolean; error?: string }>
  /** Reads Basalt details through the selected session; absent without one. */
  onBasaltDetails?: BasaltDetailsReader
}

/**
 * A provider-specific module: `components/<provider-id>.tsx`, where the file name is the Pi
 * provider id. Its default export renders inside that provider's card; an optional `Icon`
 * replaces the card's monogram.
 */
export interface ProviderComponentModule {
  default: ComponentType<ProviderComponentProps>
  Icon?: ComponentType
}

const modules = import.meta.glob<ProviderComponentModule>('./components/*.tsx', { eager: true })

const byProviderId = new Map(
  Object.entries(modules).map(([path, module]) => [
    path.slice('./components/'.length, -'.tsx'.length),
    module,
  ]),
)

/** The provider-specific module for a Pi provider id, if one exists. */
export function providerComponent(providerId: string): ProviderComponentModule | undefined {
  return byProviderId.get(providerId)
}
