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
          <label className='chat-view-control'>
            <span className='chat-view-label'>Tool view</span>
            <select
              aria-label='Tool call display'
              className='chat-view-select'
              onChange={(event) => onConversationViewChange(event.target.value as ConversationView)}
              value={conversationView}
            >
              <option value='simple'>Simplified</option>
              <option value='semi-detailed'>Semi-detailed</option>
              <option value='detailed'>Detailed</option>
            </select>
          </label>
          <label className='chat-view-control'>
            <span className='chat-view-label'>Reasoning</span>
            <select
              aria-label='Reasoning display'
              className='chat-view-select'
              onChange={(event) => onReasoningViewChange(event.target.value as ReasoningView)}
              value={reasoningView}
            >
              <option value='expanded'>Expanded</option>
              <option value='live'>Live only</option>
              <option value='collapsed'>Collapsed</option>
            </select>
          </label>
        </div>
      </div>
      <div className='chat-topbar-stats'>
        <SessionStatsBar {...formattedStats} />
      </div>
    </div>
  )
})
