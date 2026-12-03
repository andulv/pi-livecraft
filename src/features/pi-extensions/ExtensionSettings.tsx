import { useEffect, useState } from 'react'
import type {
  ExtensionSettingDefinition,
  ExtensionSettingsSnapshot,
  ExtensionSettingValue,
} from '../../../shared/extension-settings.ts'

interface ExtensionSettingsProps {
  busy: boolean
  snapshot: ExtensionSettingsSnapshot
  onChange: (extension: string, id: string, value: ExtensionSettingValue | null) => void
}

/** One expandable group for each extension that published settings to Pi. */
export function ExtensionSettings({ busy, snapshot, onChange }: ExtensionSettingsProps) {
  return (
    <>
      {snapshot.groups.length === 0 && (
        <p>No extension settings published yet. Open a Pi session, then refresh this panel.</p>
      )}
      {snapshot.groups.map((group) => {
        const primary = group.settings.filter((definition) => !definition.advanced)
        const advanced = group.settings.filter((definition) => definition.advanced)
        const setting = (definition: ExtensionSettingDefinition) => (
          <SettingRow
            busy={busy}
            definition={definition}
            extension={group.name}
            key={definition.id}
            onChange={onChange}
            snapshot={snapshot}
          />
        )
        return (
          <details className='extension-settings-group' key={group.name}>
            <summary>
              <strong title={group.name}>{group.name}</strong>
              <small>{group.settings.length}</small>
            </summary>
            <div className='extension-settings-group-content'>
              {group.description && <p>{group.description}</p>}
              {group.sourcePath && (
                <small className='extension-settings-path'>{group.sourcePath}</small>
              )}
              {primary.map(setting)}
              {advanced.length > 0 && (
                <details className='extension-settings-advanced'>
                  <summary>Advanced</summary>
                  {advanced.map(setting)}
                </details>
              )}
            </div>
          </details>
        )
      })}
      <small className='extension-settings-path'>{snapshot.path}</small>
    </>
  )
}

/** Formats a default for the label column, matching how the control words booleans. */
function defaultLabel(value: ExtensionSettingValue): string {
  return typeof value === 'boolean' ? (value ? 'On' : 'Off') : String(value)
}

interface SettingRowProps {
  busy: boolean
  definition: ExtensionSettingDefinition
  extension: string
  snapshot: ExtensionSettingsSnapshot
  onChange: (extension: string, id: string, value: ExtensionSettingValue | null) => void
}

/** One published setting: an enum or boolean choice commits immediately, text commits on blur. */
function SettingRow({ busy, definition, extension, snapshot, onChange }: SettingRowProps) {
  const stored = snapshot.values[extension]?.[definition.id]
  const override = snapshot.overrides.find((entry) =>
    entry.extension === extension && entry.id === definition.id
  )
  const [draft, setDraft] = useState(stored === undefined ? '' : String(stored))

  useEffect(() => {
    setDraft(stored === undefined ? '' : String(stored))
  }, [stored])

  const commitDraft = () => {
    const next = draft.trim()
    if (next === (stored === undefined ? '' : String(stored))) return
    onChange(extension, definition.id, next === '' ? null : next)
  }

  const fallback = definition.defaultValue === undefined ? '' : String(definition.defaultValue)
  const editable = !override
  const disabled = busy || !editable

  return (
    <div className='extension-setting-row'>
      <span className='extension-setting-label'>
        {definition.label}
        {override && <small className='extension-setting-badge'>Overridden by {override.env}
        </small>}
        {definition.defaultValue !== undefined && (
          <small>Default: {defaultLabel(definition.defaultValue)}</small>
        )}
        {definition.description && <small>{definition.description}</small>}
        {definition.effect === 'reload-required' && <small>Applies after a Pi reload.</small>}
      </span>
      <span className='extension-setting-control'>
        {definition.type === 'enum' && (
          <select
            aria-label={definition.label}
            disabled={disabled}
            onChange={(event) => onChange(extension, definition.id, event.target.value)}
            value={stored === undefined ? fallback : String(stored)}
          >
            {(definition.options ?? []).map((option) => (
              <option key={option} value={option}>{option}</option>
            ))}
          </select>
        )}
        {definition.type === 'boolean' && (
          <select
            aria-label={definition.label}
            disabled={disabled}
            onChange={(event) => onChange(extension, definition.id, event.target.value === 'true')}
            value={stored === undefined ? fallback : String(stored)}
          >
            <option value='true'>On</option>
            <option value='false'>Off</option>
          </select>
        )}
        {(definition.type === 'string' || definition.type === 'number') && (
          <input
            aria-label={definition.label}
            disabled={disabled}
            inputMode={definition.type === 'number' ? 'numeric' : undefined}
            onBlur={commitDraft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              event.currentTarget.blur()
            }}
            placeholder='Extension default'
            spellCheck={false}
            type='text'
            value={draft}
          />
        )}
        {stored !== undefined && editable && (
          <button
            aria-label={`Reset ${definition.label} to its default`}
            disabled={busy}
            onClick={() => onChange(extension, definition.id, null)}
            type='button'
          >
            Reset
          </button>
        )}
      </span>
    </div>
  )
}
