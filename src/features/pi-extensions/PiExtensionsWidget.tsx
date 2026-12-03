import { useCallback, useEffect, useState } from 'react'
import type {
  ExtensionSettingsSnapshot,
  ExtensionSettingValue,
} from '../../../shared/extension-settings.ts'
import { getExtensionSettings, type RequestCause, updateExtensionSetting } from '../../api.ts'
import { Tooltip } from '../../components/Tooltip.tsx'
import { WidgetLayout } from '../right-sidebar/WidgetLayout.tsx'
import { ExtensionSettings } from './ExtensionSettings.tsx'

/** Pi-wide configuration, independent of the selected workspace or session. */
export function PiExtensionsWidget() {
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
    load('extension-settings:open')
  }, [load])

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
        <>
          <div>
            <strong>Pi extensions</strong>
            <span>Global configuration</span>
          </div>
          <Tooltip label='Refresh Pi extension settings'>
            <button
              aria-label='Refresh Pi extension settings'
              className='icon-button pi-extensions-refresh'
              disabled={busy}
              onClick={() => load('extension-settings:manual')}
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
        </>
      }
    >
      <div aria-busy={busy} className='pi-extension-settings'>
        <p>Published settings are shared with the Pi command line and other sessions.</p>
        {error && <p className='pi-extension-settings-error' role='alert'>{error}</p>}
        {snapshot
          ? <ExtensionSettings busy={busy} onChange={changeSetting} snapshot={snapshot} />
          : !error && <p role='status'>Reading extension settings…</p>}
      </div>
    </WidgetLayout>
  )
}
