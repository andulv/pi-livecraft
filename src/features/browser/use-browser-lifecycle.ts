import { useState } from 'react'
import {
  closeBrowserSession,
  closeBrowserTab,
  createBrowserTab,
  openBrowserSession,
} from '../../api.ts'
import type { BrowserCreatedPage, BrowserInstanceTarget } from '../../../shared/types.ts'
import type { BrowserSelection } from './BrowserSessions.tsx'

/** Keys of the in-flight lifecycle action, so each control disables only itself. */
export type BrowserActionKey =
  | 'session'
  | `tab:${string}`
  | `close-tab:${string}`
  | `close-session:${string}`

/**
 * Starts and stops CLI-owned browsers for one workspace. The backend owns the process
 * lifecycle; these calls only report which action is running and what failed.
 */
export function useBrowserLifecycle(
  { workspacePath, sessionId, onPageCreated, onSessionClosed }: {
    onSessionClosed?: (browserId: string) => void
    workspacePath: string
    /** The Pi session the new browser is named after; browsers need one to be taken over. */
    sessionId?: string
    /** Reports the page a create produced, so the caller can show it. */
    onPageCreated: (selection: BrowserSelection) => void
  },
) {
  const [action, setAction] = useState<BrowserActionKey>()
  const [error, setError] = useState('')

  const run = async (key: BrowserActionKey, operation: () => Promise<unknown>): Promise<void> => {
    setAction(key)
    setError('')
    try {
      await operation()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setAction((current) => current === key ? undefined : current)
    }
  }

  /** Opens a browser named after the selected Pi session and shows its first page. */
  const openSession = () =>
    run('session', async () => {
      if (!sessionId) return undefined
      const created = await openBrowserSession(workspacePath, sessionId)
      return selectCreated(created)
    })

  const addTab = (browserId: string) =>
    run(
      `tab:${browserId}`,
      async () => selectCreated(await createBrowserTab(workspacePath, browserId)),
    )

  const closeTab = (target: BrowserInstanceTarget, onClosed?: () => void) =>
    run(`close-tab:${target.pageId}`, async () => {
      await closeBrowserTab(target)
      onClosed?.()
    })

  /** Closing a browser also stops its agent's tabs, so it asks first. */
  const closeSession = (browserId: string, onClosed?: () => void) => {
    if (
      !window.confirm(
        'Close this browser? Its tabs and unsaved page state are lost.'
          + ' An agent using it has to open a new one.',
      )
    ) {
      return Promise.resolve()
    }
    return run(`close-session:${browserId}`, async () => {
      await closeBrowserSession(workspacePath, browserId)
      onSessionClosed?.(browserId)
      onClosed?.()
    })
  }

  const selectCreated = (created: BrowserCreatedPage): void => {
    if (created.browserId && created.pageId)
      onPageCreated({ browserId: created.browserId, pageId: created.pageId })
  }

  return { action, error, sessionId, openSession, addTab, closeTab, closeSession }
}
