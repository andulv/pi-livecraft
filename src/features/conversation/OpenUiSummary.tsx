import { createParser, defineComponent, Renderer } from '@openuidev/react-lang'
import { useContext, type ReactNode } from 'react'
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
  { source, fallback }: { source: string; fallback: ReactNode },
) {
  if (!parser.parse(source).root) return fallback
  return <OpenUiCard source={source} />
}

function OpenUiCard({ source }: { source: string }) {
  const actions = useContext(OpenUiDraftContext)
  return (
    <div className='openui-summary'>
      <Renderer
        response={source}
        library={renderLibrary}
        isStreaming={false}
        publishObservability={false}
        // The only output channel a generated card has. A form's button row submits (sends its label and
        // the chosen values as the user's next message); any other button only stages an editable draft.
        onAction={actions
          ? (event) => {
            const message = messageFromAction(event)
            if (event.formName) actions.send(message)
            else actions.append(message)
          }
          : undefined}
      />
    </div>
  )
}
