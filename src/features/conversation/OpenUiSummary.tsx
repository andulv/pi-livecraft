import { createParser, defineComponent, Renderer, type OpenUIError } from '@openuidev/react-lang'
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { z } from 'zod'
import { CopyablePre } from './CodeBlock.tsx'
import { Tooltip } from '../../components/Tooltip.tsx'
import { DraftButton, ScrollingText } from './OpenUiComponents.tsx'
import { library } from './openui-library.ts'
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
    ],
  },
})
const parser = createParser(renderLibrary.toJSONSchema(), renderLibrary.root)

/** Render what OpenUI's parser resolves; show the source only when there is nothing to render. */
export default function OpenUiSummary(
  { source, fallback, submitEnabled = false }: {
    source: string
    fallback: ReactNode
    /** True only while this reply is the newest assistant turn; a form may submit from no other. */
    submitEnabled?: boolean
  },
) {
  if (!parser.parse(source).root) return fallback
  return <OpenUiCard source={source} submitEnabled={submitEnabled} />
}

function OpenUiCard(
  { source, submitEnabled }: { source: string; submitEnabled: boolean },
) {
  const actions = useContext(OpenUiDraftContext)
  // Once confirmed and sent, the message is in the thread; the submit button stays disabled.
  const [sent, setSent] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  const [showSource, setShowSource] = useState(false)
  // OpenUI reports dropped statements here (e.g. a SelectItem missing its label); show them instead
  // of silently rendering a broken form. Called with [] once everything resolves.
  const [errors, setErrors] = useState<OpenUIError[]>([])
  const [detailsOpen, setDetailsOpen] = useState(false)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const canSubmit = submitEnabled && !!actions?.send && !sent
  useEffect(() => {
    if (pending) dialogRef.current?.showModal()
  }, [pending])

  return (
    <div
      className='openui-summary'
      data-source={showSource ? 'shown' : 'hidden'}
      data-submit={canSubmit ? 'enabled' : 'disabled'}
    >
      <div className='openui-corner'>
        {errors.length > 0 && (
          <OpenUiErrorIndicator
            errors={errors}
            onCopy={actions?.append}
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
      <div hidden={showSource}>
        <Renderer
          response={source}
          library={renderLibrary}
          isStreaming={false}
          publishObservability={false}
          onError={setErrors}
          // The only output channel a generated card has. A form's button row submits (it sends its
          // label and the chosen values as the user's next message, after confirmation); any other
          // button only stages an editable draft.
          onAction={actions
            ? (event) => {
              const message = messageFromAction(event)
              if (!event.formName) actions.append(message)
              else if (canSubmit) setPending(message)
            }
            : undefined}
        />
      </div>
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
          </header>
          <pre>{pending}</pre>
          <div className='prompt-save-actions'>
            <button autoFocus onClick={() => setPending(null)} type='button'>Edit</button>
            <button
              className='primary'
              onClick={() => {
                actions?.send(pending)
                setPending(null)
                setSent(true)
              }}
              type='button'
            >
              Send
            </button>
          </div>
        </dialog>
      )}
    </div>
  )
}

/** Persistent warning indicator with a click-to-open details popover: copy the errors or stage a fix request. */
function OpenUiErrorIndicator(
  { errors, source, open, onToggle, onCopy, onRetry }: {
    errors: OpenUIError[]
    source: string
    open: boolean
    onToggle: () => void
    onCopy?: (message: string) => void
    onRetry?: (message: string) => void
  },
) {
  const popoverRef = useRef<HTMLDivElement>(null)
  const summary = errors.length === 1 ? '1 rendering issue' : `${errors.length} rendering issues`
  return (
    <>
      <Tooltip label={summary}>
        <button
          aria-expanded={open}
          aria-label={`${summary}; show details`}
          className='conversation-action-button openui-error-indicator'
          onClick={onToggle}
          type='button'
        >
          <svg aria-hidden='true' viewBox='0 0 16 16'>
            <path d='M8 1.8 15 14H1Z' fill='none' stroke='currentColor' strokeLinejoin='round' />
            <path d='M8 6v3.6M8 11.6v.2' fill='none' stroke='currentColor' strokeLinecap='round' />
          </svg>
        </button>
      </Tooltip>
      {open && (
        <div
          className='openui-error-popover'
          ref={popoverRef}
          role='dialog'
          aria-label='Rendering issues'
        >
          <header>
            <strong>{summary}</strong>
            <span>OpenUI dropped these statements, so the UI above is incomplete.</span>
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
              disabled={!onCopy}
              onClick={() =>
                onCopy?.(
                  errors
                    .map((error) =>
                      `${error.component ?? 'statement'}${
                        error.statementId
                          ? ` "${error.statementId}"`
                          : ''
                      }: ${error.message}`
                    )
                    .join('\n'),
                )}
              type='button'
            >
              Copy errors
            </button>
            <button
              className='conversation-action-button openui-text-button primary'
              disabled={!onRetry}
              onClick={() => onRetry?.(retryMessage(errors, source))}
              type='button'
            >
              Retry: ask Pi to fix
            </button>
          </div>
        </div>
      )}
    </>
  )
}
