import { useId, useMemo, useState, type FormEvent } from 'react'
import type { JsonObject } from '../../../shared/types.ts'
import {
  atlasMappingModelSuggestion,
  type AtlasModelChoice,
  modelKeys,
  parseAtlasModelChoice,
} from './atlas-mapping.ts'

/**
 * Starts a mapping run: a new session in this workspace with the chosen model, running `/atlas`. With no atlas
 * yet it fills the pane; to update an existing map it sits as a strip under the tab header.
 */
export function AtlasMappingForm({ layout, mode, models, onCancel, onStart }: {
  layout: 'panel' | 'strip'
  /** `update` when the workspace already has `.atlas/model.json`; `/atlas` then refreshes it. */
  mode: 'initialize' | 'update'
  /** The selected session's available models, offered as suggestions. */
  models: readonly JsonObject[]
  onCancel?: () => void
  /** Resolves true once the session has started; failures are reported by the caller. */
  onStart: (model: AtlasModelChoice) => Promise<boolean>
}) {
  const fieldId = useId()
  const listId = useId()
  const [value, setValue] = useState(atlasMappingModelSuggestion)
  const [starting, setStarting] = useState(false)
  const [started, setStarted] = useState(false)
  const keys = useMemo(() => modelKeys(models), [models])
  const choice = parseAtlasModelChoice(value)
  const unlisted = choice !== undefined && keys.length > 0 && !keys.includes(value.trim())

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (!choice || starting) return
    setStarting(true)
    void onStart(choice).then((ok) => {
      setStarting(false)
      if (ok) setStarted(true)
    })
  }

  if (started && layout === 'panel') {
    return (
      <div className='atlas-mapping panel'>
        <p className='atlas-mapping-title'>Mapping started</p>
        <p className='atlas-mapping-hint'>
          A new session is running <code>/atlas</code>. The map appears here once it is built.
        </p>
      </div>
    )
  }

  return (
    <form className={`atlas-mapping ${layout}`} onSubmit={submit}>
      {layout === 'panel' && (
        <p className='atlas-mapping-title'>
          {mode === 'initialize'
            ? 'No atlas for this workspace yet'
            : 'The map has not been built yet'}
        </p>
      )}
      <div className='atlas-mapping-row'>
        <label htmlFor={fieldId}>Model</label>
        <input
          aria-describedby={`${fieldId}-hint`}
          aria-invalid={choice === undefined}
          autoComplete='off'
          disabled={starting}
          id={fieldId}
          list={listId}
          onChange={(event) => setValue(event.target.value)}
          placeholder='provider/model'
          spellCheck={false}
          value={value}
        />
        <datalist id={listId}>
          {keys.map((key) => <option key={key} value={key} />)}
        </datalist>
        <div className='atlas-mapping-actions'>
          {onCancel && (
            <button disabled={starting} onClick={onCancel} type='button'>
              Cancel
            </button>
          )}
          <button className='primary' disabled={!choice || starting} type='submit'>
            {starting ? 'Starting…' : mode === 'initialize' ? 'Initialize' : 'Update map'}
          </button>
        </div>
      </div>
      <p className='atlas-mapping-hint' id={`${fieldId}-hint`}>
        {choice === undefined
          ? 'Enter a model as provider/model.'
          : unlisted
          ? 'Not in this session\u2019s model list; it may still be available.'
          : (
            <>
              Starts a new session here with this model and runs <code>/atlas</code>
              {mode === 'initialize'
                ? ': it reads the code, writes .atlas/model.json, and builds the map.'
                : ': it rereads the code and updates the groups.'}
            </>
          )}
      </p>
    </form>
  )
}
