import { createParser, defineComponent, Renderer } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui/genui-lib'
import '@openuidev/react-ui/styles/index.css'
import { useContext, useState, type ReactNode } from 'react'
import { z } from 'zod'
import { OpenUiDraftContext } from './openui-draft.ts'
import { isOpenUiSummary } from './openui-summary.ts'
import './openui-crawl.css'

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

function OpeningCrawl({ title, story }: { title: string; story: string }) {
  const [mode, setMode] = useState<'ready' | 'playing' | 'paused' | 'finished'>('ready')
  const animated = mode === 'playing' || mode === 'paused'
  return (
    <section aria-label='Opening crawl' className='opening-crawl' data-mode={mode}>
      <div className='opening-crawl-stage' tabIndex={0}>
        <div className='opening-crawl-copy' onAnimationEnd={() => setMode('finished')}>
          <strong>{title}</strong>
          <p>{story}</p>
        </div>
      </div>
      <button
        type='button'
        className='openui-local-control opening-crawl-control'
        onClick={() => setMode(mode === 'playing' ? 'paused' : 'playing')}
      >
        {animated
          ? (mode === 'paused' ? 'Resume crawl' : 'Pause crawl')
          : mode === 'finished'
          ? 'Replay crawl'
          : 'Play crawl'}
      </button>
    </section>
  )
}

const draft = defineComponent({
  name: 'DraftPrompt',
  description: 'Append to the local composer without sending.',
  props: z.object({ label: z.string(), prompt: z.string() }),
  component: ({ props }) => <DraftButton {...props} />,
})
const crawl = defineComponent({
  name: 'StarWarsCrawl',
  description: 'A user-played opening crawl with a static reading mode.',
  props: z.object({ title: z.string(), story: z.string() }),
  component: ({ props }) => <OpeningCrawl {...props} />,
})
const library = openuiLibrary.extend({ components: { add: [draft, crawl] } })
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
