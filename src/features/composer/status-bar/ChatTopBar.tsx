import { memo } from 'react'
import type { SessionStats, SessionSummary } from '../../../../shared/types.ts'
import { formatSessionStats } from '../composer-utils.ts'
import { SessionInfo } from './SessionInfo.tsx'
import { SessionStats as SessionStatsBar } from './SessionStats.tsx'

type ConversationView = 'simple' | 'semi-detailed' | 'detailed'
type ReasoningView = 'expanded' | 'live' | 'collapsed'

/** Compact session strip with independent tool and reasoning display controls. */
export const ChatTopBar = memo(function ChatTopBar(
  {
    session,
    running,
    compacting,
    stats,
    conversationView,
    reasoningView,
    onConversationViewChange,
    onReasoningViewChange,
  }: {
    session: SessionSummary
    running: boolean
    compacting: boolean
    stats: SessionStats | null
    conversationView: ConversationView
    reasoningView: ReasoningView
    onConversationViewChange: (view: ConversationView) => void
    onReasoningViewChange: (view: ReasoningView) => void
  },
) {
  const formattedStats = formatSessionStats(stats)
  return (
    <div className='chat-topbar' aria-label='Session status'>
      <div className='chat-topbar-name'>
        {compacting
          ? (
            <div aria-label='Compaction in progress' className='composer-compacting' role='status'>
              <span aria-hidden='true' className='composer-compacting-spinner' /> Compacting…
            </div>
          )
          : <SessionInfo name={session.name} active={running} />}
        <div className='chat-view-controls'>
          <select
            aria-label='Tool call display'
            className='chat-view-select'
            onChange={(event) => onConversationViewChange(event.target.value as ConversationView)}
            value={conversationView}
          >
            <option value='simple'>Tools: Simplified</option>
            <option value='semi-detailed'>Tools: Semi-detailed</option>
            <option value='detailed'>Tools: Detailed</option>
          </select>
          <select
            aria-label='Reasoning display'
            className='chat-view-select'
            onChange={(event) => onReasoningViewChange(event.target.value as ReasoningView)}
            value={reasoningView}
          >
            <option value='expanded'>Reasoning: Expanded</option>
            <option value='live'>Reasoning: Live only</option>
            <option value='collapsed'>Reasoning: Collapsed</option>
          </select>
        </div>
      </div>
      <div className='chat-topbar-stats'>
        <SessionStatsBar {...formattedStats} />
      </div>
    </div>
  )
})
