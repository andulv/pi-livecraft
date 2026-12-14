import { useCallback, useEffect, useState } from 'react'
import type { ProviderInfo, ProvidersSnapshot } from '../../../shared/providers.ts'
import type { TerminalInstanceInfo } from '../../../shared/types.ts'
import { getProviders, loginProvider, logoutProvider, refreshProviders } from '../../api.ts'
import { Tooltip } from '../../components/Tooltip.tsx'
import { WidgetLayout } from '../right-sidebar/WidgetLayout.tsx'

/**
 * Every provider Pi holds a credential for, one card each. Login runs Pi's own
 * `pi auth login` in an embedded terminal; logout removes the stored credential.
 */
export function ProvidersWidget({
  onOpenTerminal,
  sessionId,
  workspacePath,
}: {
  onOpenTerminal: (terminal: TerminalInstanceInfo) => void
  sessionId: string
  workspacePath: string
}) {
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

  const refresh = useCallback(
    () => run('refresh', async () => setSnapshot(await refreshProviders(sessionId || undefined))),
    [run, sessionId],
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

  return (
    <WidgetLayout
      header={
        <div className='providers-header'>
          <div>
            <strong>Providers and logins</strong>
            <span>{subtitle}</span>
          </div>
          <Tooltip label='Refresh providers'>
            <button
              aria-label='Refresh providers'
              className='icon-button providers-refresh'
              disabled={busy !== null || snapshot?.sessionsAvailable === false}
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
      <div aria-busy={busy !== null} className='providers-content'>
        {error && <p className='providers-error' role='alert'>{error}</p>}
        {snapshot?.refreshedAt && cards.length === 0 && (
          <p className='providers-empty'>No provider has a login or API key yet.</p>
        )}
        {cards.map((provider) => (
          <ProviderCard
            busy={busy}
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
      </div>
    </WidgetLayout>
  )
}

function ProviderCard({
  busy,
  onLogin,
  onLogout,
  provider,
}: {
  busy: string | null
  onLogin: (provider: string) => void
  onLogout: (provider: ProviderInfo) => void
  provider: ProviderInfo
}) {
  const broken = !provider.configured
  return (
    <section aria-label={provider.name} className='provider-card'>
      <div className='provider-card-heading'>
        <span aria-hidden='true' className='provider-card-icon'>
          {provider.name.slice(0, 1).toUpperCase()}
        </span>
        <div className='provider-card-title'>
          <h2>{provider.name}</h2>
          <span>{provider.id}</span>
        </div>
        <span className={`provider-card-badge${broken ? ' alert' : ''}`}>
          {broken ? 'Not resolving' : authKind(provider)}
        </span>
      </div>
      <dl className='provider-card-facts'>
        <div>
          <dt>Credential</dt>
          <dd>{authDescription(provider)}</dd>
        </div>
        <div>
          <dt>Models</dt>
          <dd>{provider.modelCount}</dd>
        </div>
      </dl>
      <div className='provider-card-actions'>
        <button
          className='providers-action'
          disabled={busy !== null}
          onClick={() => onLogin(provider.id)}
          type='button'
        >
          {busy === `login:${provider.id}` ? 'Opening…' : broken ? 'Log in' : 'Log in again'}
        </button>
        {provider.authSource === 'stored' && (
          <button
            className='providers-action danger'
            disabled={busy !== null}
            onClick={() => onLogout(provider)}
            type='button'
          >
            {busy === `logout:${provider.id}` ? 'Logging out…' : 'Log out'}
          </button>
        )}
      </div>
    </section>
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
