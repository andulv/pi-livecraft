import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import {
  PROVIDERS_STATUS_KEY,
  type ProviderInfo,
  type ProvidersReport,
} from '../shared/providers.ts'

/**
 * Publishes every provider Pi's model registry knows, with its secret-free authentication
 * status (Pi's public `getProviderAuthStatus`). Credentials are global to the Pi installation,
 * so any session's report describes them all; it is published at session start and on the
 * private `/livecraft-providers` command, which first refreshes the registry so credential
 * changes made by other processes are seen.
 */
export default function registerProviders(pi: ExtensionAPI): void {
  pi.on('session_start', (_event, ctx) => publish(ctx))
  pi.registerCommand('livecraft-providers', {
    description: 'Refresh the Pi Livecraft provider and login inventory',
    handler: async (_args, ctx) => {
      // `pi auth login/logout` run in another process; Pi's availability snapshot only re-reads
      // the credential store and models.json on refresh. No network: catalogs stay as they are.
      await ctx.modelRegistry.refresh({ allowNetwork: false })
      publish(ctx)
    },
  })
}

function publish(ctx: ExtensionContext): void {
  const registry = ctx.modelRegistry
  const models = registry.getAll()
  const modelCounts = new Map<string, number>()
  const firstModel = new Map<string, (typeof models)[number]>()
  for (const model of models) {
    modelCounts.set(model.provider, (modelCounts.get(model.provider) ?? 0) + 1)
    if (!firstModel.has(model.provider)) firstModel.set(model.provider, model)
  }
  const ids = new Set([...modelCounts.keys(), ...registry.getRegisteredProviderIds()])
  const providers: ProviderInfo[] = []
  for (const id of ids) {
    const status = registry.getProviderAuthStatus(id)
    const model = firstModel.get(id)
    const provider: ProviderInfo = {
      id,
      name: registry.getProviderDisplayName(id),
      configured: status.configured,
      oauth: status.configured && model !== undefined && registry.isUsingOAuth(model),
      modelCount: modelCounts.get(id) ?? 0,
    }
    if (status.source) provider.authSource = status.source
    if (status.label) provider.authLabel = status.label
    providers.push(provider)
  }
  providers.sort((a, b) => a.name.localeCompare(b.name))
  const report: ProvidersReport = {
    protocol: 'pi-livecraft.providers',
    version: 1,
    refreshedAt: Date.now(),
    providers,
  }
  ctx.ui.setStatus(PROVIDERS_STATUS_KEY, JSON.stringify(report))
}
