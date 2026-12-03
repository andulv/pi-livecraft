import { useCallback, useEffect, useState } from 'react'
import type {
  ExtensionSettingsSnapshot,
  ExtensionSettingValue,
} from '../../../shared/extension-settings.ts'
import { getExtensionSettings, type RequestCause, updateExtensionSetting } from '../../api.ts'
import { Tooltip } from '../../components/Tooltip.tsx'
import { WidgetLayout } from '../right-sidebar/WidgetLayout.tsx'
import { ExtensionSettings } from './ExtensionSettings.tsx'
import { InstalledExtensions } from './InstalledExtensions.tsx'

/** Pi-wide configuration, independent of the selected workspace or session. */
export function PiExtensionsWidget({ workspaces }: { workspaces: readonly string[] }) {
  const [view, setView] = useState<'inventory' | 'settings'>('inventory')
  const [revision, setRevision] = useState(0)
  const [snapshot, setSnapshot] = useState<ExtensionSettingsSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback((cause: RequestCause) => {
    setBusy(true)
    setError(null)
    void getExtensionSettings(cause)
      .then(setSnapshot)
      .catch((cause) =>
        setError(cause instanceof Error ? cause.message : 'Could not read settings.')
      )
      .finally(() => setBusy(false))
  }, [])

  useEffect(() => {
    if (view === 'settings') load('extension-settings:open')
  }, [view, load])

  function changeSetting(extension: string, id: string, value: ExtensionSettingValue | null): void {
    setBusy(true)
    setError(null)
    void updateExtensionSetting(extension, id, value)
      .then(setSnapshot)
      .catch((cause) =>
        setError(cause instanceof Error ? cause.message : 'Could not save setting.')
      )
      .finally(() => setBusy(false))
  }

  return (
    <WidgetLayout
      header={
        <div className='pi-extension-header'>
          <div>
            <strong>Pi extensions</strong>
            <span>Installed extensions and settings</span>
          </div>
          <Tooltip
            label={view === 'inventory'
              ? 'Refresh installed extensions'
              : 'Refresh Pi extension settings'}
          >
            <button
              aria-label={view === 'inventory'
                ? 'Refresh installed extensions'
                : 'Refresh Pi extension settings'}
              className='icon-button pi-extensions-refresh'
              disabled={busy}
              onClick={() =>
                view === 'inventory'
                  ? setRevision((value) => value + 1)
                  : load('extension-settings:manual')}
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
          <div aria-label='Pi extensions view' className='pi-extension-modes' role='group'>
            <button
              aria-pressed={view === 'inventory'}
              disabled={busy}
              onClick={() => setView('inventory')}
              type='button'
            >
              Inventory
            </button>
            <button
              aria-pressed={view === 'settings'}
              disabled={busy}
              onClick={() => setView('settings')}
              type='button'
            >
              Settings
            </button>
          </div>
        </div>
      }
    >
      {view === 'inventory'
        ? <InstalledExtensions workspaces={workspaces} revision={revision} />
        : (
          <div aria-busy={busy} className='pi-extension-settings'>
            <p>Published settings are shared with the Pi command line and other sessions.</p>
            {error && <p className='pi-extension-settings-error' role='alert'>{error}</p>}
            {snapshot
              ? <ExtensionSettings busy={busy} onChange={changeSetting} snapshot={snapshot} />
              : !error && <p role='status'>Reading extension settings…</p>}
          </div>
        )}
    </WidgetLayout>
  )
}
