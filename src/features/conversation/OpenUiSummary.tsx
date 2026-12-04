import { createParser, defineComponent, Renderer } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui/genui-lib'
import '@openuidev/react-ui/styles/index.css'
import { useContext, useState, type ReactNode } from 'react'
import { z } from 'zod'
import { Tooltip } from '../../components/Tooltip.tsx'
import { OpenUiDraftContext } from './openui-draft.ts'
import { isOpenUiSummary } from './openui-summary.ts'
import './openui-scrolling-text.css'

function DraftButton({ label, prompt }: { label: string; prompt: string }) {
  const append = useContext(OpenUiDraftContext)
  return (
    <button
      className='openui-local-control'
      disabled={!append}
      onClick={() => append?.(prompt)}
      title={prompt}
      type='button'
    >
      Add to draft: {label}
    </button>
  )
}

function ScrollingText({ title, text }: { title: string; text: string }) {
  const [crawl, setCrawl] = useState(false)
  const [paused, setPaused] = useState(false)
  return (
    <section
      aria-label='Scrolling text'
      className='scrolling-text'
      data-view={crawl ? 'crawl' : 'flat'}
      data-paused={crawl && paused ? 'true' : 'false'}
    >
      <div
        className='scrolling-text-stage'
        onClick={crawl ? () => setPaused(!paused) : undefined}
        tabIndex={0}
      >
        <div className='scrolling-text-copy'>
          {title && <strong>{title}</strong>}
          <p>{text}</p>
        </div>
      </div>
      <Tooltip label={crawl ? 'Flat view' : 'Crawl view'}>
        <button
          aria-label={crawl ? 'Show as flat text' : 'Show as crawling text'}
          aria-pressed={crawl}
          className='conversation-action-button scrolling-text-toggle'
          onClick={() => {
            setCrawl(!crawl)
            setPaused(false)
          }}
          type='button'
        >
          <svg aria-hidden='true' viewBox='0 0 16 16'>
            {crawl
              ? (
                <path
                  d='M3 4h10M3 8h10M3 12h10'
                  fill='none'
                  stroke='currentColor'
                  strokeLinecap='round'
                />
              )
              : (
                <path
                  d='M2.5 5.5 8 3l5.5 2.5L8 8zm0 3L8 11l5.5-2.5M2.5 11.5 8 14l5.5-2.5'
                  fill='none'
                  stroke='currentColor'
                  strokeLinecap='round'
                  strokeLinejoin='round'
                />
              )}
          </svg>
        </button>
      </Tooltip>
    </section>
  )
}

const draft = defineComponent({
  name: 'DraftPrompt',
  description: 'Append to the local composer without sending.',
  props: z.object({ label: z.string(), prompt: z.string() }),
  component: ({ props }) => <DraftButton {...props} />,
})
const scrollingText = defineComponent({
  name: 'ScrollingTextView',
  description: 'Titled scrolling text with a scroll reading mode and a perspective crawl mode.',
  props: z.object({ title: z.string(), text: z.string() }),
  component: ({ props }) => <ScrollingText {...props} />,
})
const library = openuiLibrary.extend({ components: { add: [draft, scrollingText] } })
const parser = createParser(library.toJSONSchema(), library.root)

/** Check the bounded host profile before invoking the stock parser or rendering any content. */
export default function OpenUiSummary(
  { source, fallback }: { source: string; fallback: ReactNode },
) {
  if (!isOpenUiSummary(source)) return fallback
  const { root, meta } = parser.parse(source)
  if (
    !root || meta.incomplete || meta.errors.length || meta.unresolved.length || meta.orphaned.length
  ) return fallback
  return (
    <div className='openui-summary'>
      <Renderer
        response={source}
        library={library}
        isStreaming={false}
        publishObservability={false}
      />
    </div>
  )
}
