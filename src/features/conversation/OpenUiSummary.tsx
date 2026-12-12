import { createParser, defineComponent, Renderer, type OpenUIError } from '@openuidev/react-lang'
import { ThemeProvider } from '@openuidev/react-ui'
import { useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { z } from 'zod'
import { CopyablePre } from './CodeBlock.tsx'
import { Tooltip } from '../../components/Tooltip.tsx'
import { DraftButton, ScrollingText } from './OpenUiComponents.tsx'
import { QuestionField, QuestionsForm } from './OpenUiQuestions.tsx'
import { SubmitButton } from './OpenUiSubmitButton.tsx'
import { OpenUiSubmitContext } from './openui-submit.ts'
import { livecraftDarkTheme, livecraftLightTheme } from './openui-theme.ts'
import { library } from '../../../shared/openui-library.ts'
import { messageFromAction, retryMessage } from './openui-action.ts'
import { OpenUiDraftContext } from './openui-draft.ts'
import '@openuidev/react-ui/styles/index.css'
import './openui-scrolling-text.css'
import './openui-controls.css'

/** The renderable library: the schema-only library with Livecraft's React implementations swapped in. */
const renderLibrary = library.extend({
  components: {
    override: [
      defineComponent({
        name: 'DraftPrompt',
        description: 'Append to the local composer without sending.',
        props: z.object({ label: z.string(), prompt: z.string() }),
        component: DraftButton,
      }),
      defineComponent({
        name: 'ScrollingTextView',
        description: 'Titled scrolling text with a flat reading mode and a perspective crawl mode.',
        props: z.object({ title: z.string(), text: z.string() }),
        component: ScrollingText,
      }),
      defineComponent({
        name: 'Button',
        description: 'Clickable button with Livecraft submit semantics.',
        props: library.components.Button.props,
        component: SubmitButton,
      }),
      defineComponent({
        name: 'Question',
        description: library.components.Question.description,
        props: library.components.Question.props,
        component: QuestionField,
      }),
      defineComponent({
        name: 'Questions',
        description: library.components.Questions.description,
        props: library.components.Questions.props,
        component: QuestionsForm,
      }),
    ],
  },
})
const parser = createParser(renderLibrary.toJSONSchema(), renderLibrary.root)

/** Render what OpenUI's parser resolves; show the source only when there is nothing to render. */
export default function OpenUiSummary(
  {
    source,
    fallback,
    initialState,
    readOnly = false,
    streamEnabled = false,
    submitEnabled = false,
  }: {
    source: string
    fallback: ReactNode
    /** Disable every control, e.g. an answered form; text stays selectable and the toolbar usable. */
    readOnly?: boolean
    /** OpenUI form state to hydrate, e.g. the values of an answered `ask_user_question` form. */
    initialState?: Record<string, unknown>
    /** True while the reply is still streaming: OpenUI renders the partial program and blocks actions. */
    streamEnabled?: boolean
    /** True only while this reply is the newest assistant turn; a form may submit from no other. */
    submitEnabled?: boolean
  },
) {
  // While streaming a partial program may not have a root yet; show the source until it does.
  if (!parser.parse(source).root) return fallback
  return (
    <OpenUiCard
      initialState={initialState}
      readOnly={readOnly}
      source={source}
      streamEnabled={streamEnabled}
      submitEnabled={submitEnabled}
    />
  )
}

function OpenUiCard(
  { initialState, readOnly, source, streamEnabled, submitEnabled }: {
    initialState?: Record<string, unknown>
    readOnly: boolean
    source: string
    streamEnabled: boolean
    submitEnabled: boolean
  },
) {
  const actions = useContext(OpenUiDraftContext)
  // Submit semantics. count drives the badge; cooling is the 1s lock after a send; exhausted keeps a
  // no-resubmit button disabled after its first send. Not-latest only tones the button down.
  const [count, setCount] = useState(0)
  const [cooling, setCooling] = useState(false)
  const [pending, setPending] = useState<{ message: string; superseded: boolean } | null>(null)
  const [showSource, setShowSource] = useState(false)
  // OpenUI reports dropped statements here (e.g. a SelectItem missing its label); show them instead
  // of silently rendering a broken form. Called with [] once everything resolves.
  const [errors, setErrors] = useState<OpenUIError[]>([])
  const [detailsOpen, setDetailsOpen] = useState(false)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const canSubmit = !!actions?.send
  const submitState = {
    count,
    cooling,
    exhausted: (allowResubmit: boolean) => !allowResubmit && count > 0,
  }
  useEffect(() => {
    if (pending) dialogRef.current?.showModal()
  }, [pending])
  /** Delivers a confirmed submit and starts the lock and cooldown the submit buttons read. */
  const deliver = (message: string, state?: Record<string, unknown>) => {
    actions?.send(message, state)
    setCount((current) => current + 1)
    setCooling(true)
    window.setTimeout(() => setCooling(false), 1000)
  }

  return (
    <ThemeProvider
      cssSelector='.openui-summary'
      darkTheme={livecraftDarkTheme}
      lightTheme={livecraftLightTheme}
    >
      <div
        className='openui-summary'
        data-source={showSource ? 'shown' : 'hidden'}
        data-readonly={readOnly ? 'true' : undefined}
        data-submit={submitEnabled ? 'enabled' : 'superseded'}
      >
        <div className='openui-corner'>
          {errors.length > 0 && (
            <OpenUiErrorIndicator
              errors={errors}
              onRetry={actions?.append}
              open={detailsOpen}
              source={source}
              onToggle={() => setDetailsOpen(!detailsOpen)}
            />
          )}
          <Tooltip label={showSource ? 'Show UI' : 'Show source'}>
            <button
              aria-label={showSource ? 'Show the rendered UI' : 'Show the OpenUI source'}
              aria-pressed={showSource}
              className='conversation-action-button openui-source-toggle'
              onClick={() => setShowSource(!showSource)}
              type='button'
            >
              <svg aria-hidden='true' viewBox='0 0 16 16'>
                {showSource
                  ? (
                    <path
                      d='M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8Z'
                      fill='none'
                      stroke='currentColor'
                    />
                  )
                  : (
                    <path
                      d='m5.5 4.5-3.5 3.5 3.5 3.5m5-7 3.5 3.5-3.5 3.5'
                      fill='none'
                      stroke='currentColor'
                      strokeLinecap='round'
                      strokeLinejoin='round'
                    />
                  )}
                <circle cx='8' cy='8' fill='currentColor' r='1.6' />
              </svg>
            </button>
          </Tooltip>
        </div>
        {/* The renderer stays mounted while the source is shown, so toggling never discards entered values. */}
        <OpenUiSubmitContext.Provider value={submitState}>
          <div hidden={showSource}>
            <Renderer
              response={source}
              initialState={initialState}
              library={renderLibrary}
              // Streaming is OpenUI's own "interactions disabled" mode: every control renders disabled
              // and no action fires. A read-only card relies on it for one more reason: default values
              // are not written while streaming, so they cannot race `initialState` (applied in the
              // Renderer's effect, after its children's) and overwrite the answered values.
              isStreaming={streamEnabled || readOnly}
              publishObservability={false}
              onError={setErrors}
              // The only output channel a generated card has. A form's button row submits (it sends its
              // label and the chosen values as the user's next message, after confirmation); any other
              // button only stages an editable draft.
              onAction={actions
                ? (event) => {
                  const message = messageFromAction(event)
                  if (!event.formName) actions.append(message)
                  else if (actions.sendWithoutConfirmation) deliver(message, event.formState)
                  else if (canSubmit) setPending({ message, superseded: !submitEnabled })
                }
                : undefined}
            />
          </div>
        </OpenUiSubmitContext.Provider>
        {showSource && <CopyablePre>{source}</CopyablePre>}
        {pending && (
          <dialog
            aria-labelledby='openui-submit-title'
            className='openui-submit-dialog'
            onCancel={() => setPending(null)}
            onClose={() => setPending(null)}
            ref={dialogRef}
          >
            <header>
              <h2 id='openui-submit-title'>Send this response?</h2>
              <p>It goes to Pi as your next message, exactly as if you typed it.</p>
              {pending.superseded && (
                <p className='openui-submit-warning' role='alert'>
                  <svg aria-hidden='true' viewBox='0 0 16 16'>
                    <path
                      d='M8 1.8 15 14H1Z'
                      fill='none'
                      stroke='currentColor'
                      strokeLinejoin='round'
                    />
                    <path
                      d='M8 6v3.6M8 11.6v.2'
                      fill='none'
                      stroke='currentColor'
                      strokeLinecap='round'
                    />
                  </svg>
                  The conversation has moved on since this card was shown. Pi will see this as a new
                  request, not an answer to the card that asked.
                </p>
              )}
            </header>
            <pre>{pending.message}</pre>
            <div className='prompt-save-actions'>
              <button autoFocus onClick={() => setPending(null)} type='button'>Edit</button>
              <button
                className='primary'
                onClick={() => {
                  deliver(pending.message)
                  setPending(null)
                }}
                type='button'
              >
                Send
              </button>
            </div>
          </dialog>
        )}
      </div>
    </ThemeProvider>
  )
}

/**
 * Persistent warning indicator plus a Retry button in the card's corner toolbar. Neither can be
 * dismissed. Clicking the indicator opens a portaled, scrollable list of what OpenUI dropped; the
 * portal puts it above the conversation scroll so it is never clipped.
 */
function OpenUiErrorIndicator(
  { errors, source, open, onToggle, onRetry }: {
    errors: OpenUIError[]
    source: string
    open: boolean
    onToggle: () => void
    onRetry?: (message: string) => void
  },
) {
  const anchorRef = useRef<HTMLButtonElement>(null)
  const [position, setPosition] = useState<{ top: number; right: number } | null>(null)
  useLayoutEffect(() => {
    if (!open) return
    const update = () => {
      const rect = anchorRef.current?.getBoundingClientRect()
      if (rect)
        setPosition({
          top: rect.bottom + 6,
          right: Math.max(8, window.innerWidth - rect.right),
        })
    }
    update()
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [open])
  const summary = errors.length === 1 ? '1 rendering issue' : `${errors.length} rendering issues`
  const describe = (error: OpenUIError) =>
    `${error.component ?? 'statement'}${
      error.statementId ? ` "${error.statementId}"` : ''
    }: ${error.message}`
  return (
    <>
      <Tooltip label={summary}>
        <button
          aria-expanded={open}
          aria-label={`${summary}; show details`}
          className='conversation-action-button openui-error-indicator'
          onClick={onToggle}
          ref={anchorRef}
          type='button'
        >
          <svg aria-hidden='true' viewBox='0 0 16 16'>
            <path d='M8 1.8 15 14H1Z' fill='none' stroke='currentColor' strokeLinejoin='round' />
            <path d='M8 6v3.6M8 11.6v.2' fill='none' stroke='currentColor' strokeLinecap='round' />
          </svg>
        </button>
      </Tooltip>
      <Tooltip label='Retry: ask Pi to fix these and regenerate'>
        <button
          aria-label='Retry: ask Pi to fix these errors and regenerate the UI'
          className='conversation-action-button openui-retry-button'
          disabled={!onRetry}
          onClick={() => onRetry?.(retryMessage(errors, source))}
          type='button'
        >
          <svg aria-hidden='true' viewBox='0 0 16 16'>
            <path
              d='M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 1.8v3.4h-3.4'
              fill='none'
              stroke='currentColor'
              strokeLinecap='round'
              strokeLinejoin='round'
            />
          </svg>
        </button>
      </Tooltip>
      {open && position && createPortal(
        <div
          aria-label='Rendering issues'
          className='openui-error-popover'
          role='dialog'
          style={{ top: position.top, right: position.right }}
        >
          <header>
            <strong>{summary}</strong>
            <span>
              OpenUI dropped these statements, so the card is incomplete. Retry asks Pi to fix them.
            </span>
          </header>
          <ul>
            {errors.map((error, index) => (
              <li key={index}>
                <code>
                  {error.component ?? 'statement'}
                  {error.statementId
                    ? ` "${error.statementId}"`
                    : ''}
                </code>
                <span>{error.message}</span>
              </li>
            ))}
          </ul>
          <div className='openui-error-actions'>
            <button
              className='conversation-action-button openui-text-button'
              onClick={() => void navigator.clipboard.writeText(errors.map(describe).join('\n'))}
              type='button'
            >
              Copy errors
            </button>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
