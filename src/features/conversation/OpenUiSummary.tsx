import { createParser, defineComponent, Renderer } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui/genui-lib'
import '@openuidev/react-ui/styles/index.css'
import { useContext, useState, type ReactNode } from 'react'
import { z } from 'zod'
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
  const [view, setView] = useState<'scroll' | 'crawl'>('scroll')
  const [crawl, setCrawl] = useState<'ready' | 'playing' | 'paused' | 'finished'>('ready')
  const animated = crawl === 'playing' || crawl === 'paused'
  return (
    <section
      aria-label='Scrolling text'
      className='scrolling-text'
      data-view={view}
      data-crawl={crawl}
    >
      <div className='scrolling-text-stage' tabIndex={0}>
        <div className='scrolling-text-copy' onAnimationEnd={() => setCrawl('finished')}>
          {title && <strong>{title}</strong>}
          <p>{text}</p>
        </div>
      </div>
      <div className='scrolling-text-controls'>
        <button
          type='button'
          className='openui-local-control'
          aria-pressed={view === 'crawl'}
          onClick={() => {
            const next = view === 'scroll' ? 'crawl' : 'scroll'
            setView(next)
            setCrawl('ready')
          }}
        >
          {view === 'scroll' ? 'Crawl view' : 'Scroll view'}
        </button>
        {view === 'crawl' && (
          <button
            type='button'
            className='openui-local-control scrolling-text-play'
            onClick={() => setCrawl(crawl === 'playing' ? 'paused' : 'playing')}
          >
            {animated
              ? (crawl === 'paused' ? 'Resume crawl' : 'Pause crawl')
              : crawl === 'finished'
              ? 'Replay crawl'
              : 'Play crawl'}
          </button>
        )}
      </div>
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
