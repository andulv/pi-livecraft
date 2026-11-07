import type { RecentSession, SessionSummary } from '../../../shared/types.ts'
import { browserCliSessionName, browserSessionOwner } from '../../../shared/browser-session-name.ts'
import { sessionIdFromFilePath } from '../../../shared/shub-agent-session.ts'
import { placeholderSessionTitle } from '../../../shared/session-title.ts'

/** Reuse loaded workspace metadata; manager IDs can differ from logical Pi IDs after resume. */
export function browserSessionNames(
  workspacePath: string,
  recentSessions: readonly RecentSession[],
  liveSessions: readonly SessionSummary[],
): ReadonlyMap<string, string> {
  const names = new Map<string, string>()
  for (const session of recentSessions) {
    if (session.cwd === workspacePath && session.name) names.set(session.id, session.name)
  }
  for (const session of liveSessions) {
    if (session.cwd !== workspacePath || !session.name) continue
    const id = sessionIdFromFilePath(session.sessionPath) ?? session.id
    if (session.name !== placeholderSessionTitle || !names.has(id)) names.set(id, session.name)
  }
  return names
}

/** A non-destructive way to address an existing CLI browser from its workspace. */
export function browserSessionCommand(workspacePath: string, name: string): string {
  const quote = (value: string): string => `'${value.replaceAll('\'', '\'\\\'\'')}'`
  return `cd -- ${quote(workspacePath)} && playwright-cli -s=${quote(name)} tab-list`
}

/** Additional named browsers keep their suffix so accounts/runs remain distinguishable. */
export function browserSessionLabel(name: string, names: ReadonlyMap<string, string>): string {
  const owner = browserSessionOwner(name)
  const title = owner && names.get(owner.sessionId)
  return title ? `${title}${owner?.suffix ? ` · ${owner.suffix}` : ''}` : name
}

/**
 * The browser identity for one live session. Matches the identity extension: manager
 * process ids can differ from the logical Pi id after resume, so the session file wins.
 */
export function browserSessionIdentity(
  session: SessionSummary,
): { sessionId: string; name: string } {
  const sessionId = sessionIdFromFilePath(session.sessionPath) ?? session.id
  return { sessionId, name: browserCliSessionName(sessionId) }
}
