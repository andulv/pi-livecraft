import { useContext, useState } from 'react'
import { Tooltip } from '../../components/Tooltip.tsx'
import { OpenUiDraftContext } from './openui-draft.ts'

export function DraftButton(
  { props: { label, prompt } }: { props: { label: string; prompt: string } },
) {
  const actions = useContext(OpenUiDraftContext)
  return (
    <button
      className='openui-local-control'
      disabled={!actions}
      onClick={() => actions?.append(prompt)}
      title={prompt}
      type='button'
    >
      Add to draft: {label}
    </button>
  )
}

export function ScrollingText(
  { props: { title, text } }: { props: { title: string; text: string } },
) {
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
