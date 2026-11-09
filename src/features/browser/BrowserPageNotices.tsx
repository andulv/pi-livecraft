import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import type {
  BrowserDialog,
  BrowserDialogAnswer,
  BrowserPageUi,
  BrowserPickerKind,
} from '../../../shared/types.ts'

const pickerTitles: Record<BrowserPickerKind, string> = {
  select: 'Dropdown open',
  color: 'Color picker open',
  date: 'Date picker open',
}

function pickerHint(kind: BrowserPickerKind, interactive: boolean): string {
  if (!interactive) return 'Its popup cannot be shown here. Enable Interact to use the keyboard.'
  if (kind === 'select') {
    return 'Its list cannot be shown here. Use ↑ ↓ and Enter to choose, or Esc to close.'
  }
  if (kind === 'date') return 'It cannot be shown here. Type the date, or press Esc to close.'
  return 'It cannot be shown here. Press Esc to close.'
}

const dialogTitles: Record<BrowserDialog['type'], string> = {
  alert: 'The page says',
  confirm: 'The page asks you to confirm',
  prompt: 'The page asks for input',
  beforeunload: 'Leave this page?',
}

/**
 * Browser UI the screencast cannot show, stacked over the bottom of the page: a native
 * picker hint and the page's JavaScript dialog. Rendered only while the viewer socket is
 * open. Answering a dialog is an explicit action, offered in read-only mode too, because
 * the dialog blocks the page and its capture (Interact needs a live page).
 */
export function BrowserPageNotices(
  { ui, interactive, wantsFocus, onAnswer }: {
    ui: BrowserPageUi
    interactive: boolean
    /** Asked once per dialog: whether the person was working in this page when it opened. */
    wantsFocus: () => boolean
    onAnswer: (answer: BrowserDialogAnswer) => void
  },
) {
  if (!ui.dialog && !ui.picker) return null
  return (
    <div className='browser-notices'>
      {ui.dialog && (
        <DialogNotice
          dialog={ui.dialog}
          key={ui.dialog.id}
          onAnswer={onAnswer}
          wantsFocus={wantsFocus}
        />
      )}
      {ui.picker && !ui.dialog && (
        <p className='browser-notice browser-picker-notice' role='status'>
          <strong>{pickerTitles[ui.picker]}</strong>
          <span>{pickerHint(ui.picker, interactive)}</span>
        </p>
      )}
    </div>
  )
}

function DialogNotice(
  { dialog, wantsFocus, onAnswer }: {
    dialog: BrowserDialog
    wantsFocus: () => boolean
    onAnswer: (answer: BrowserDialogAnswer) => void
  },
) {
  const [promptText, setPromptText] = useState(dialog.defaultPrompt ?? '')
  const [answered, setAnswered] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)
  const titleId = useId()
  const messageId = useId()
  const isPrompt = dialog.type === 'prompt'
  const cancellable = dialog.type !== 'alert'
  const leaving = dialog.type === 'beforeunload'

  // Decided once, when this dialog appears (the notice is keyed by dialog id).
  const [takeFocus] = useState(wantsFocus)
  useEffect(() => {
    if (!takeFocus) return
    const target = formRef.current?.querySelector<HTMLElement>('input, button[type="submit"]')
    target?.focus()
    if (target instanceof HTMLInputElement) target.select()
  }, [takeFocus])

  function answer(accept: boolean): void {
    if (answered) return
    setAnswered(true)
    onAnswer(
      accept && isPrompt
        ? { dialogId: dialog.id, accept, promptText }
        : { dialogId: dialog.id, accept },
    )
  }

  function submit(event: FormEvent): void {
    event.preventDefault()
    answer(true)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>): void {
    if (event.key !== 'Escape') return
    event.preventDefault()
    answer(!cancellable)
  }

  return (
    <form
      aria-describedby={messageId}
      aria-labelledby={titleId}
      className='browser-notice browser-dialog'
      onKeyDown={handleKeyDown}
      onSubmit={submit}
      ref={formRef}
      role='alertdialog'
    >
      <strong id={titleId}>{dialogTitles[dialog.type]}</strong>
      <p className='browser-dialog-message' id={messageId}>
        {dialog.message || (leaving ? 'Changes you made may not be saved.' : '')}
      </p>
      {isPrompt && (
        <input
          aria-label='Answer'
          disabled={answered}
          onChange={(event) => setPromptText(event.target.value)}
          spellCheck={false}
          value={promptText}
        />
      )}
      <div className='browser-dialog-actions'>
        {cancellable && (
          <button
            className='browser-control'
            disabled={answered}
            onClick={() => answer(false)}
            type='button'
          >
            {leaving ? 'Stay' : 'Cancel'}
          </button>
        )}
        <button
          className='browser-control browser-primary-control'
          disabled={answered}
          type='submit'
        >
          {leaving ? 'Leave' : 'OK'}
        </button>
      </div>
    </form>
  )
}
