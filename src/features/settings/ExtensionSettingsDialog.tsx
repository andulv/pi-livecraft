import { useEffect } from 'react'
import type {
  ExtensionSettingsSnapshot,
  ExtensionSettingValue,
} from '../../../shared/extension-settings.ts'
import { ExtensionSettings } from './ExtensionSettings.tsx'

interface ExtensionSettingsDialogProps {
  extensionGroup: string
  snapshot: ExtensionSettingsSnapshot | null
  error: string | null
  onChange: (extension: string, id: string, value: ExtensionSettingValue | null) => void
  onRetry: () => void
  onOpenAll: () => void
  onClose: () => void
}

/** Focused settings dialog for one extension, using the same editor as the global settings tab. */
export function ExtensionSettingsDialog(
  {
    extensionGroup,
    snapshot,
    error,
    onChange,
    onRetry,
    onOpenAll,
    onClose,
  }: ExtensionSettingsDialogProps,
) {
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onClose])

  const group = snapshot?.groups.find((candidate) => candidate.name === extensionGroup)

  return (
    <div
      className='settings-backdrop extension-settings-dialog-backdrop'
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) onClose()
      }}
    >
      <section
        aria-labelledby='extension-settings-dialog-title'
        aria-modal='true'
        className='settings-panel extension-settings-dialog'
        role='dialog'
      >
        <header>
          <div>
            <span>Extension settings</span>
            <h2 id='extension-settings-dialog-title'>{group?.name ?? extensionGroup}</h2>
          </div>
          <button aria-label='Close extension settings' autoFocus onClick={onClose} type='button'>
            ×
          </button>
        </header>
        <div className='settings-content extension-settings-dialog-content'>
          <ExtensionSettings
            error={error}
            groupName={extensionGroup}
            onChange={onChange}
            onRetry={onRetry}
            snapshot={snapshot}
          />
        </div>
        <footer>
          <button onClick={onOpenAll} type='button'>All extension settings</button>
          <button className='primary' onClick={onClose} type='button'>Done</button>
        </footer>
      </section>
    </div>
  )
}
