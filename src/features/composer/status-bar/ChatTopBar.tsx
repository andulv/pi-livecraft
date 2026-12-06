import { memo } from 'react'
import { ACTIVITY_DETAIL_STATUS_KEY } from '../../../../shared/extension-status.ts'
import type { SessionStats, SessionSummary } from '../../../../shared/types.ts'
import type {
  ConversationView,
  ReasoningView,
  TurnView,
} from '../../conversation/message-display.ts'
import { formatSessionStats, formatTokens } from '../composer-utils.ts'
import { DetailViewControl } from './DetailViewControl.tsx'
import { SessionInfo } from './SessionInfo.tsx'
import { SessionStats as SessionStatsBar } from './SessionStats.tsx'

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
        <DetailViewControl
          conversationView={conversationView}
          onConversationViewChange={onConversationViewChange}
          onReasoningViewChange={onReasoningViewChange}
          onTurnViewChange={onTurnViewChange}
          reasoningView={reasoningView}
          turnView={turnView}
        />
      </div>
      <div className='chat-topbar-stats'>
        <SessionStatsBar
          {...formattedStats}
          compactions={formatTokens(compactions)}
          mediaAttachments={formatTokens(mediaAttachments)}
          turns={formattedStats.userMessages}
        />
      </div>
      <ExtensionStatuses statuses={session.extensionStatuses} />
    </div>
  )
})

/**
 * Extension footer statuses, as Pi's terminal shows them under its editor. The activity detail
 * appears under the working indicator instead, so it is left out here.
 */
function ExtensionStatuses({ statuses }: { statuses?: Record<string, string> }) {
  const entries = Object
    .entries(statuses ?? {})
    .filter(([key]) => key !== ACTIVITY_DETAIL_STATUS_KEY)
    .sort(([left], [right]) => left.localeCompare(right))
  if (entries.length === 0) return null
  return (
    <div aria-label='Extension statuses' className='chat-topbar-extensions'>
      {entries.map(([key, text]) => (
        <span className='chat-extension-status' key={key} title={`${key}: ${text}`}>{text}</span>
      ))}
    </div>
  )
}
