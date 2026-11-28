import { memo } from 'react'
import type { SessionStats, SessionSummary } from '../../../../shared/types.ts'
import { formatSessionStats, formatTokens } from '../composer-utils.ts'
import { SessionInfo } from './SessionInfo.tsx'
import { SessionStats as SessionStatsBar } from './SessionStats.tsx'

type ConversationView = 'simple' | 'semi-detailed' | 'detailed'
type ReasoningView = 'expanded' | 'live' | 'collapsed' | 'hidden'
type TurnView = 'show' | 'responses' | 'hide'

/** Compact session strip with independent chat display controls. */
export const ChatTopBar = memo(function ChatTopBar(
  {
    session,
    running,
    compacting,
    stats,
    mediaAttachments,
    compactions,
    conversationView,
    reasoningView,
    turnView,
    onConversationViewChange,
    onReasoningViewChange,
    onTurnViewChange,
  }: {
    session: SessionSummary
    running: boolean
    compacting: boolean
    stats: SessionStats | null
    mediaAttachments: number
    compactions: number
    conversationView: ConversationView
    reasoningView: ReasoningView
    turnView: TurnView
    onConversationViewChange: (view: ConversationView) => void
    onReasoningViewChange: (view: ReasoningView) => void
    onTurnViewChange: (view: TurnView) => void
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
            <span aria-hidden='true' className='chat-view-label'>
              <span className='chat-view-label-full'>Tool view</span>
              <span className='chat-view-label-short'>T</span>
            </span>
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
            <span aria-hidden='true' className='chat-view-label'>
              <span className='chat-view-label-full'>Reasoning</span>
              <span className='chat-view-label-short'>R</span>
            </span>
            <select
              aria-label='Reasoning display'
              className='chat-view-select'
              onChange={(event) => onReasoningViewChange(event.target.value as ReasoningView)}
              value={reasoningView}
            >
              <option value='expanded'>Expanded</option>
              <option value='live'>Live only</option>
              <option value='collapsed'>Collapsed</option>
              <option value='hidden'>Hidden</option>
            </select>
          </label>
          <label className='chat-view-control'>
            <span aria-hidden='true' className='chat-view-label'>
              <span className='chat-view-label-full'>Turn</span>
              <span className='chat-view-label-short'>#</span>
            </span>
            <select
              aria-label='Turn summary display'
              className='chat-view-select'
              onChange={(event) => onTurnViewChange(event.target.value as TurnView)}
              value={turnView}
            >
              <option value='show'>Show</option>
              <option value='responses'>Responses</option>
              <option value='hide'>Hide</option>
            </select>
          </label>
        </div>
      </div>
      <div className='chat-topbar-stats'>
        <SessionStatsBar
          {...formattedStats}
          compactions={formatTokens(compactions)}
          mediaAttachments={formatTokens(mediaAttachments)}
          turns={formattedStats.userMessages}
        />
      </div>
    </div>
  )
})
