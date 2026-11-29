import { Tooltip } from '../../../components/Tooltip.tsx'

type StatIconName = 'attachment' | 'compaction' | 'message' | 'token' | 'tool' | 'turn'

/** Displays cumulative session usage grouped by tokens, messages, and session activity. */
export function SessionStats(
  {
    assistantMessages,
    cachePercent,
    compactions,
    cost,
    inputTokens,
    mediaAttachments,
    outputTokens,
    toolCalls,
    turns,
    userMessages,
  }: {
    assistantMessages: string
    cachePercent: string
    compactions: string
    cost: string
    inputTokens: string
    mediaAttachments: string
    outputTokens: string
    toolCalls: string
    turns: string
    userMessages: string
  },
) {
  return (
    <div className='composer-stats'>
      <span className='composer-stat-group composer-token-stats'>
        <Tooltip label='Tokens'>
          <span aria-hidden='true' className='composer-stat-icon composer-primary-stat-icon'>
            <StatIcon name='token' />
          </span>
        </Tooltip>
        <b className='composer-stat-label'>Tokens</b>
        <span aria-label={`Input tokens: ${inputTokens}`} className='composer-stat-direction'>
          <DirectionIcon direction='up' />
          {inputTokens}
        </span>
        <small aria-label={`${cachePercent} cached`} className='composer-cache'>
          {cachePercent} <span className='composer-cache-word'>cached</span>
        </small>
        <span aria-label={`Output tokens: ${outputTokens}`} className='composer-stat-direction'>
          <DirectionIcon direction='down' />
          {outputTokens}
        </span>
      </span>
      <span className='composer-stat-group composer-message-counts'>
        <Tooltip label='Messages'>
          <span aria-hidden='true' className='composer-stat-icon composer-primary-stat-icon'>
            <StatIcon name='message' />
          </span>
        </Tooltip>
        <b className='composer-stat-label'>Messages</b>
        <span aria-label={`User messages: ${userMessages}`} className='composer-stat-direction'>
          <DirectionIcon direction='up' />
          {userMessages}
        </span>
        <Tooltip label='Image and media attachments'>
          <small
            aria-label={`Image and media attachments: ${mediaAttachments}`}
            className='composer-message-media'
          >
            <StatIcon name='attachment' />
            {mediaAttachments}
          </small>
        </Tooltip>
        <span
          aria-label={`Assistant messages: ${assistantMessages}`}
          className='composer-stat-direction'
        >
          <DirectionIcon direction='down' />
          {assistantMessages}
        </span>
      </span>
      <ActivityStat icon='tool' label='Tools' value={toolCalls} />
      <ActivityStat icon='turn' label='Turns' value={turns} />
      <ActivityStat icon='compaction' label='Compactions' value={compactions} />
      <span
        aria-label={`Session cost: ${cost}`}
        className='composer-stat-group composer-stat-cost'
      >
        {cost}
      </span>
    </div>
  )
}

function ActivityStat(
  { icon, label, value }: { icon: StatIconName; label: string; value: string },
) {
  return (
    <span className='composer-stat-group composer-stat-activity'>
      <Tooltip label={label}>
        <span aria-hidden='true' className='composer-stat-icon'>
          <StatIcon name={icon} />
        </span>
      </Tooltip>
      <b className='composer-stat-label'>{label}</b>
      <span aria-label={`${label}: ${value}`}>{value}</span>
    </span>
  )
}

function DirectionIcon({ direction }: { direction: 'up' | 'down' }) {
  return (
    <svg
      aria-hidden='true'
      className={`composer-stat-direction-icon composer-stat-direction-${direction}`}
      viewBox='0 0 12 12'
    >
      <path d='M6 10V2M3 5l3-3 3 3' />
    </svg>
  )
}

function StatIcon({ name }: { name: StatIconName }) {
  return (
    <svg aria-hidden='true' viewBox='0 0 16 16'>
      {name === 'attachment' && (
        <path d='m6 5-2.5 2.5a3 3 0 0 0 4.25 4.25L12 7.5a2 2 0 0 0-2.83-2.83l-4.1 4.1a1 1 0 0 0 1.41 1.41l3.7-3.7' />
      )}
      {name === 'token' && (
        <>
          <path d='M4 3h8v3H4zM4 8h5v5H4zM11 8h1v5h-1z' />
        </>
      )}
      {name === 'message' && <path d='M2.5 3.5h11v7h-6L4 13v-2.5H2.5Z' />}
      {name === 'tool' && (
        <path d='M6.2 9.8 3.4 12.6a1.4 1.4 0 0 1-2-2l2.8-2.8a4 4 0 0 1 5-5l-2.3 2.3 2 2 2.3-2.3a4 4 0 0 1-5 5Z' />
      )}
      {name === 'turn' && (
        <>
          <path d='M12.5 6A5 5 0 0 0 4 3.7L2.5 5.5' />
          <path d='M2.5 2v3.5H6M3.5 10A5 5 0 0 0 12 12.3l1.5-1.8' />
          <path d='M13.5 14v-3.5H10' />
        </>
      )}
      {name === 'compaction' && (
        <>
          <path d='M2 3h12M2 13h12' />
          <path d='m5 6 3 2 3-2M5 10l3-2 3 2' />
        </>
      )}
    </svg>
  )
}

/** Displays current context-window pressure as a compact two-line block in the
    composer's action row: label + tokens, meter + percent beneath. With `onOpen` the
    block is a button that opens manual compaction. */
export function ContextUsage(
  { contextClass, contextTokens, contextPercent, contextPercentValue, onOpen }: {
    contextClass: string
    contextTokens: string
    contextPercent: string
    contextPercentValue: number | null
    onOpen?: () => void
  },
) {
  const usage = contextPercentValue !== null
    ? `Context usage: ${contextTokens} (${contextPercent})`
    : undefined
  const content = (
    <>
      <span className='composer-context-label'>
        <b>Context</b>
        <small className='composer-context-tokens'>{contextTokens}</small>
      </span>
      {contextPercentValue !== null && (
        <span className='composer-context-meter'>
          <progress
            aria-label={`Context usage: ${contextTokens} (${contextPercent})`}
            max={100}
            value={contextPercentValue}
          />
          {contextPercent}
        </span>
      )}
    </>
  )
  const className = `composer-context composer-stats ${contextClass}`
  return onOpen
    ? (
      <button
        aria-label={`${usage ?? 'Context usage'}. Compact context…`}
        className={`${className} composer-context-button`}
        onClick={onOpen}
        title={`${usage ? `${usage}. ` : ''}Compact context…`}
        type='button'
      >
        {content}
      </button>
    )
    : <span className={className} title={usage}>{content}</span>
}
