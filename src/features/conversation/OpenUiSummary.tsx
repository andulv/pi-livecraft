import { createParser, defineComponent, Renderer } from '@openuidev/react-lang'
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { z } from 'zod'
import { DraftButton, ScrollingText } from './OpenUiComponents.tsx'
import { library } from './openui-library.ts'
import { messageFromAction } from './openui-action.ts'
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

function OpenUiCard({ source, submitEnabled }: { source: string; submitEnabled: boolean }) {
  const actions = useContext(OpenUiDraftContext)
  // Once confirmed and sent, the message is in the thread; the submit button stays disabled.
  const [sent, setSent] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const canSubmit = submitEnabled && !!actions?.send && !sent
  useEffect(() => {
    if (pending) dialogRef.current?.showModal()
  }, [pending])

  return (
    <div className='openui-summary' data-submit={canSubmit ? 'enabled' : 'disabled'}>
      <Renderer
        response={source}
        library={renderLibrary}
        isStreaming={false}
        publishObservability={false}
        // The only output channel a generated card has. A form's button row submits (it sends its label
        // and the chosen values as the user's next message, after confirmation); any other button only
        // stages an editable draft.
        onAction={actions
          ? (event) => {
            const message = messageFromAction(event)
            if (!event.formName) actions.append(message)
            else if (canSubmit) setPending(message)
          }
          : undefined}
      />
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
