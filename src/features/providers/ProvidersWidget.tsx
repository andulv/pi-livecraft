import { useCallback, useEffect, useState } from 'react'
import type { ProviderInfo, ProvidersSnapshot } from '../../../shared/providers.ts'
import type { QuotaSnapshot, TerminalInstanceInfo } from '../../../shared/types.ts'
import { getProviders, loginProvider, logoutProvider, refreshProviders } from '../../api.ts'
import { Tooltip } from '../../components/Tooltip.tsx'
import { WidgetLayout } from '../right-sidebar/WidgetLayout.tsx'
import { type ProviderComponentProps, providerComponent } from './provider-components.ts'
import { formatNow, formatNowDate, formatRelativeDate } from './quota/quota-format.ts'
import { useCurrentTime } from './quota/quota-hooks.ts'
import { QuotaSettings } from './quota/QuotaParts.tsx'

/** Quota data and actions forwarded from `App.tsx` to provider-specific components. */
type QuotaProps = Omit<ProviderComponentProps, 'provider' | 'now'> & {
  onQuotaAutostartChange: (enabled: boolean) => Promise<void>
}

/**
 * Every provider Pi holds a credential for, one card each. Login runs Pi's own
 * `pi auth login` in an embedded terminal; logout removes the stored credential. A card also
 * renders the provider's own component from `components/<provider-id>.tsx` when one exists.
 */
export function ProvidersWidget({
  onBasaltDetails,
  onOpenTerminal,
  onQuotaAutostartChange,
  onQuotaRefresh,
  onQuotaReset,
  quotas,
  sessionId,
  workspacePath,
}: QuotaProps & {
  onOpenTerminal: (terminal: TerminalInstanceInfo) => void
  sessionId: string
  workspacePath: string
}) {
  const now = useCurrentTime()
  const [snapshot, setSnapshot] = useState<ProvidersSnapshot | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [addProvider, setAddProvider] = useState('')

  const run = useCallback(async (label: string, action: () => Promise<void>) => {
    setBusy(label)
    setError(null)
    try {
      await action()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The provider request failed.')
    } finally {
      setBusy(null)
    }
  }, [])

  // One button refreshes both the provider inventory and the provider quota readings.
  const quotaRefreshAvailable = Boolean(quotas && !quotas.sessionRequired)
  const refresh = useCallback(
    () =>
      run('refresh', async () => {
        const [providers] = await Promise.all([
          refreshProviders(sessionId || undefined),
          quotaRefreshAvailable ? onQuotaRefresh() : undefined,
        ])
        setSnapshot(providers)
      }),
    [onQuotaRefresh, quotaRefreshAvailable, run, sessionId],
  )

  useEffect(() => {
    let cancelled = false
    void run('load', async () => {
      const loaded = await getProviders()
      if (cancelled) return
      setSnapshot(loaded)
      // A backend restart leaves no report until a session republishes one.
      if (!loaded.refreshedAt && loaded.sessionsAvailable) {
        const refreshed = await refreshProviders()
        if (!cancelled) setSnapshot(refreshed)
      }
    })
    return () => {
      cancelled = true
    }
  }, [run])

  const providers = snapshot?.providers ?? []
  // A stored credential that no longer resolves still gets a card, so it can be repaired.
  const cards = providers.filter((provider) =>
    provider.configured || provider.authSource === 'stored'
  )
  const unconfigured = providers.filter((provider) => !cards.includes(provider))

  function login(provider: string): void {
    void run(`login:${provider}`, async () => {
      onOpenTerminal(await loginProvider(workspacePath, provider))
    })
  }

  function logout(provider: ProviderInfo): void {
    if (
      !window.confirm(
        `Log out of ${provider.name}? Pi removes its stored credential; environment variables and models.json are unchanged.`,
      )
    ) return
    void run(`logout:${provider.id}`, async () => {
      setSnapshot(await logoutProvider(provider.id, sessionId || undefined))
    })
  }

  const subtitle = !snapshot
    ? 'Reading providers…'
    : !snapshot.refreshedAt
    ? snapshot.sessionsAvailable ? 'No report yet' : 'Open a Pi session to read providers'
    : `${cards.length} configured`
  const quotasUpdatedAt = quotaUpdatedAt(quotas)
  const hasQuotaComponent = cards.some((provider) => providerComponent(provider.id))
  const componentProps = {
    quotas,
    now,
    onBasaltDetails,
    onQuotaRefresh,
    onQuotaReset,
  } satisfies Omit<ProviderComponentProps, 'provider'>

  return (
    <WidgetLayout
      header={
        <div className='providers-header'>
          <div>
            <strong>Providers and logins</strong>
            <span>
              {subtitle}
              {quotasUpdatedAt ? ` · quotas ${formatRelativeDate(quotasUpdatedAt)}` : ''}
            </span>
          </div>
          <Tooltip label='Refresh providers and quotas'>
            <button
              aria-label='Refresh providers and quotas'
              className='icon-button providers-refresh'
              disabled={busy !== null || quotas?.refreshing
                || snapshot?.sessionsAvailable === false}
              onClick={() => void refresh()}
              type='button'
            >
              <svg
                aria-hidden='true'
                fill='none'
                stroke='currentColor'
                strokeLinecap='round'
                strokeLinejoin='round'
                strokeWidth='1.7'
                viewBox='0 0 24 24'
              >
                <path d='M20 11a8 8 0 1 0-2 6m2-12v6h-6' />
              </svg>
            </button>
          </Tooltip>
        </div>
      }
    >
      <div aria-busy={busy !== null || quotas?.refreshing} className='providers-content'>
        {error && <p className='providers-error' role='alert'>{error}</p>}
        {quotas && hasQuotaComponent && (
          <QuotaSettings onAutostartChange={onQuotaAutostartChange} quotas={quotas} />
        )}
        {quotas?.sessionRequired && hasQuotaComponent && (
          <p className='providers-empty'>Open a Pi session to read quotas.</p>
        )}
        {snapshot?.refreshedAt && cards.length === 0 && (
          <p className='providers-empty'>No provider has a login or API key yet.</p>
        )}
        {cards.map((provider) => (
          <ProviderCard
            busy={busy}
            componentProps={componentProps}
            key={provider.id}
            onLogin={login}
            onLogout={logout}
            provider={provider}
          />
        ))}
        {unconfigured.length > 0 && (
          <form
            className='providers-add'
            onSubmit={(event) => {
              event.preventDefault()
              if (addProvider) login(addProvider)
            }}
          >
            <label htmlFor='providers-add-select'>Log in to another provider</label>
            <div>
              <select
                id='providers-add-select'
                onChange={(event) => setAddProvider(event.target.value)}
                value={addProvider}
              >
                <option value=''>Choose a provider…</option>
                {unconfigured.map((provider) => (
                  <option key={provider.id} value={provider.id}>{provider.name}</option>
                ))}
              </select>
              <button
                className='providers-action primary'
                disabled={!addProvider || busy !== null}
                type='submit'
              >
                Log in
              </button>
            </div>
          </form>
        )}
        {hasQuotaComponent && (
          <p className='quota-now'>Now {formatNowDate(now)} · {formatNow(now)}</p>
        )}
      </div>
    </WidgetLayout>
  )
}

function ProviderCard({
  busy,
  componentProps,
  onLogin,
  onLogout,
  provider,
}: {
  busy: string | null
  componentProps: Omit<ProviderComponentProps, 'provider'>
  onLogin: (provider: string) => void
  onLogout: (provider: ProviderInfo) => void
  provider: ProviderInfo
}) {
  const broken = !provider.configured
  const specific = providerComponent(provider.id)
  const Specific = specific?.default
  const Icon = specific?.Icon
  return (
    <section aria-label={provider.name} className='provider-card'>
      <div className='provider-card-heading'>
        <span aria-hidden='true' className='provider-card-icon'>
          {Icon ? <Icon /> : provider.name.slice(0, 1).toUpperCase()}
        </span>
        <div className='provider-card-title'>
          <h2>{provider.name}</h2>
          <span>
            {provider.id} · {provider.modelCount} model{provider.modelCount === 1 ? '' : 's'}
          </span>
        </div>
        <span
          className={`provider-card-badge${broken ? ' alert' : ''}`}
          title={authDescription(provider)}
        >
          {broken ? 'Not resolving' : authKind(provider)}
        </span>
        <div className='provider-card-actions'>
          <Tooltip
            label={broken ? `Log in to ${provider.name}` : `Log in to ${provider.name} again`}
          >
            <button
              aria-label={broken
                ? `Log in to ${provider.name}`
                : `Log in to ${provider.name} again`}
              className='provider-card-action'
              disabled={busy !== null}
              onClick={() => onLogin(provider.id)}
              type='button'
            >
              <LoginIcon />
            </button>
          </Tooltip>
          {provider.authSource === 'stored' && (
            <Tooltip label={`Log out of ${provider.name}`}>
              <button
                aria-label={`Log out of ${provider.name}`}
                className='provider-card-action danger'
                disabled={busy !== null}
                onClick={() => onLogout(provider)}
                type='button'
              >
                <LogoutIcon />
              </button>
            </Tooltip>
          )}
        </div>
      </div>
      {Specific && <Specific {...componentProps} provider={provider} />}
    </section>
  )
}

/** Arrow entering a door: start Pi's login flow. */
function LoginIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.8'
      viewBox='0 0 24 24'
    >
      <path d='M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 16l4-4-4-4M14 12H4' />
    </svg>
  )
}

/** Arrow leaving a door: remove the stored credential. */
function LogoutIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.8'
      viewBox='0 0 24 24'
    >
      <path d='M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M16 16l4-4-4-4M20 12H10' />
    </svg>
  )
}

function authKind(provider: ProviderInfo): string {
  if (provider.oauth) return 'Subscription'
  switch (provider.authSource) {
    case 'environment':
      return 'Environment'
    case 'models_json_key':
    case 'models_json_command':
      return 'models.json'
    case 'runtime':
      return 'Runtime'
    case 'fallback':
      return 'Ambient'
    default:
      return 'API key'
  }
}

function authDescription(provider: ProviderInfo): string {
  if (!provider.configured) return 'Stored credential does not resolve'
  const source = provider.oauth
    ? 'Account login'
    : provider.authSource === 'stored'
    ? 'Stored API key'
    : provider.authSource === 'environment'
    ? 'Environment variable'
    : provider.authSource === 'models_json_key'
    ? 'Key in models.json'
    : provider.authSource === 'models_json_command'
    ? 'Command in models.json'
    : provider.authSource === 'runtime'
    ? 'Runtime API key'
    : provider.authSource === 'fallback'
    ? 'Ambient credentials'
    : 'Configured'
  return provider.authLabel ? `${source} · ${provider.authLabel}` : source
}

function quotaUpdatedAt(quotas: QuotaSnapshot | null): number {
  if (!quotas) return 0
  return Math.max(
    quotas.openai.updatedAt ?? 0,
    quotas.anthropic.updatedAt ?? 0,
    quotas.copilot.updatedAt ?? 0,
    quotas.glm.updatedAt ?? 0,
    quotas.qwen.updatedAt ?? 0,
    quotas.opencodeGo.updatedAt ?? 0,
    quotas.basalt?.updatedAt ?? 0,
  )
}
