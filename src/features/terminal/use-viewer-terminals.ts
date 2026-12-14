import { useCallback, useEffect, useState } from 'react'
import {
  closeTerminalInstance,
  createTerminalInstance,
  getTerminalStatus,
  listTerminalInstances,
  startTerminalSession,
  stopTerminalSession,
  updateTerminalSettings,
} from '../../api.ts'
import type { TerminalInstanceInfo, TerminalSessionStatus } from '../../../shared/types.ts'
import { terminalTabId } from '../workspace/workspace-viewer-state.ts'

/** The viewer-state actions terminal tabs need. */
interface TerminalTabActions {
  handleOpenTab: (tabId: string) => void
  handleCloseTabs: (tabIds: readonly string[]) => void
}

/** The workspace's terminals and the actions behind terminal tabs and the + menu. */
export interface ViewerTerminals {
  /** Every terminal the backend holds for the workspace, in creation order. */
  instances: readonly TerminalInstanceInfo[]
  /** Re-reads the list; the + menu calls it so shells opened elsewhere appear. */
  refresh: () => void
  /** Creates a terminal and opens its tab. */
  createTerminal: () => Promise<void>
  /** Lists a terminal the backend created elsewhere (such as a provider login) and opens its tab. */
  openTerminal: (terminal: TerminalInstanceInfo) => void
  /** Ends the shell (asking first when a program is running in it) and closes its tab. */
  closeTerminal: (terminalId: string) => Promise<boolean>
  restartTerminal: (terminalId: string) => Promise<void>
  renameTerminal: (terminalId: string, name: string) => Promise<void>
  setTerminalShared: (terminalId: string, shared: boolean) => Promise<void>
  /** Folds a status pushed to an open terminal tab into the list. */
  noteStatus: (terminalId: string, status: TerminalSessionStatus) => void
}

/**
 * Owns the terminal list of one workspace. The backend is the source of truth, because a
 * terminal is shared by every Livecraft window and by agents; tabs only reference IDs. The
 * list is read on mount, when the document becomes visible, and when the + menu opens; open
 * tabs keep it current through their status pushes.
 */
export function useViewerTerminals(
  workspacePath: string,
  tabs: TerminalTabActions,
  onError: (message: string) => void,
): ViewerTerminals {
  const [instances, setInstances] = useState<TerminalInstanceInfo[]>([])
  const { handleOpenTab, handleCloseTabs } = tabs

  const refresh = useCallback(() => {
    listTerminalInstances(workspacePath)
      .then((listed) => setInstances(listed))
      .catch(() => {})
  }, [workspacePath])

  useEffect(() => {
    setInstances([])
    refresh()
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [refresh])

  const patch = useCallback((terminalId: string, changes: Partial<TerminalInstanceInfo>) => {
    setInstances((current) =>
      current.some((instance) => instance.id === terminalId)
        ? current.map((instance) =>
          instance.id === terminalId ? { ...instance, ...changes } : instance
        )
        : current
    )
  }, [])

  const noteStatus = useCallback((terminalId: string, status: TerminalSessionStatus) => {
    setInstances((current) => {
      const known = current.find((instance) => instance.id === terminalId)
      const next: TerminalInstanceInfo = {
        id: terminalId,
        name: status.name ?? known?.name ?? 'Terminal',
        state: status.state,
        shared: status.shared ?? known?.shared ?? false,
      }
      if (
        known && known.name === next.name && known.state === next.state
        && known.shared === next.shared
      ) return current
      return known
        ? current.map((instance) => instance.id === terminalId ? next : instance)
        : [...current, next]
    })
  }, [])

  const createTerminal = useCallback(async () => {
    try {
      const created = await createTerminalInstance(workspacePath)
      setInstances((current) => [...current, created])
      handleOpenTab(terminalTabId(created.id))
    } catch (error) {
      onError(error instanceof Error ? error.message : 'The terminal could not be created')
    }
  }, [handleOpenTab, onError, workspacePath])

  const openTerminal = useCallback((terminal: TerminalInstanceInfo) => {
    setInstances((current) =>
      current.some((instance) => instance.id === terminal.id) ? current : [...current, terminal]
    )
    handleOpenTab(terminalTabId(terminal.id))
  }, [handleOpenTab])

  const closeTerminal = useCallback(async (terminalId: string) => {
    const target = { workspacePath, terminalId }
    const status = await getTerminalStatus(target).catch(() => undefined)
    if (
      status?.foreground
      && !window.confirm(
        `${status.foreground} is running in ${
          status.name ?? 'this terminal'
        }. Close the terminal and end it?`,
      )
    ) return false
    handleCloseTabs([terminalTabId(terminalId)])
    setInstances((current) => current.filter((instance) => instance.id !== terminalId))
    await closeTerminalInstance(target).catch(() => {})
    return true
  }, [handleCloseTabs, workspacePath])

  const restartTerminal = useCallback(async (terminalId: string) => {
    const target = { workspacePath, terminalId }
    try {
      await stopTerminalSession(target)
      await startTerminalSession(target)
    } catch (error) {
      onError(error instanceof Error ? error.message : 'The terminal could not restart')
    }
  }, [onError, workspacePath])

  const renameTerminal = useCallback(async (terminalId: string, name: string) => {
    try {
      const status = await updateTerminalSettings({ workspacePath, terminalId }, { name })
      patch(terminalId, { name: status.name ?? name })
    } catch (error) {
      onError(error instanceof Error ? error.message : 'The terminal could not be renamed')
    }
  }, [onError, patch, workspacePath])

  const setTerminalShared = useCallback(async (terminalId: string, shared: boolean) => {
    try {
      const status = await updateTerminalSettings({ workspacePath, terminalId }, { shared })
      patch(terminalId, { shared: status.shared ?? shared })
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Sharing could not be changed')
    }
  }, [onError, patch, workspacePath])

  return {
    instances,
    refresh,
    createTerminal,
    openTerminal,
    closeTerminal,
    restartTerminal,
    renameTerminal,
    setTerminalShared,
    noteStatus,
  }
}
