/**
 * React hook wrapping the pure workspace viewer-state model. Manages one
 * `Record<workspacePath, WorkspaceViewerState>` map and derives the selected
 * workspace's state from the current `workspacePath`.
 *
 * Workspace switching is a key lookup — no setState calls for viewer state,
 * no reset callback, no intermediate blank state.
 */

import { useCallback, useEffect, useState } from 'react'
import {
  type PaneView,
  type WorkspaceViewerState,
  activateTab,
  activeViewOf,
  closeOtherTabs,
  closeTabs,
  defaultViewerState,
  openFile,
  openGitDiff,
  openTab,
  pinTab,
  readPersistedStates,
  STORAGE_KEY,
  writePersistedStates,
} from './workspace-viewer-state.ts'

export type { PaneView, WorkspaceViewerState }

/** Stable action callbacks for one workspace's viewer state. */
export interface WorkspaceViewerActions {
  handleOpenFile: (path: string) => void
  handleOpenGitDiff: (
    path: string,
    diff: string,
    before: string,
    beforeAvailable: boolean,
    after: string,
    afterAvailable: boolean,
    commitHash?: string,
  ) => void
  handlePinTab: (id: string) => void
  /** Opens a terminal, browser, or Atlas tab, or switches to it when already open. */
  handleOpenTab: (tabId: string) => void
  handleActivateTab: (tabId: string) => void
  handleCloseTabs: (tabIds: readonly string[]) => void
  handleCloseOtherTabs: (tabId: string) => void
}

/**
 * Owns per-workspace viewer state with localStorage persistence.
 *
 * On workspace switch, the new workspace's state is available immediately via
 * map lookup — zero additional setState calls. FileContentPane still remounts
 * via `key={workspacePath}` to dispose runtime file content and viewer
 * resources; this hook only manages the tab/view metadata.
 */
export function useWorkspaceViewerState(
  workspacePath: string,
): WorkspaceViewerState & WorkspaceViewerActions & { activeView: PaneView | null } {
  const [states, setStates] = useState<Record<string, WorkspaceViewerState>>(() =>
    readPersistedStates(window.localStorage.getItem(STORAGE_KEY))
  )

  // Persist on every change. The payload is small and writes happen on user
  // actions (tab open/close), not on every render.
  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEY, writePersistedStates(states))
  }, [states])

  const current = states[workspacePath] ?? defaultViewerState()

  /** Applies a pure transition to the current workspace entry in the map. */
  const update = useCallback(
    (transition: (state: WorkspaceViewerState) => WorkspaceViewerState): void => {
      setStates((prev) => {
        const entry = prev[workspacePath] ?? defaultViewerState()
        const next = transition(entry)
        if (next === entry) return prev
        return { ...prev, [workspacePath]: next }
      })
    },
    [workspacePath],
  )

  const handleOpenFile = useCallback(
    (path: string) => update((state) => openFile(state, path)),
    [update],
  )
  const handleOpenGitDiff = useCallback(
    (
      path: string,
      diff: string,
      before: string,
      beforeAvailable: boolean,
      after: string,
      afterAvailable: boolean,
      commitHash?: string,
    ) =>
      update((state) =>
        openGitDiff(state, path, diff, before, beforeAvailable, after, afterAvailable, commitHash)
      ),
    [update],
  )
  const handlePinTab = useCallback(
    (id: string) => update((state) => pinTab(state, id)),
    [update],
  )
  const handleOpenTab = useCallback(
    (tabId: string) => update((state) => openTab(state, tabId)),
    [update],
  )
  const handleActivateTab = useCallback(
    (tabId: string) => update((state) => activateTab(state, tabId)),
    [update],
  )
  const handleCloseTabs = useCallback(
    (tabIds: readonly string[]) => update((state) => closeTabs(state, tabIds)),
    [update],
  )
  const handleCloseOtherTabs = useCallback(
    (tabId: string) => update((state) => closeOtherTabs(state, tabId)),
    [update],
  )

  return {
    ...current,
    activeView: activeViewOf(current),
    handleOpenFile,
    handleOpenGitDiff,
    handlePinTab,
    handleOpenTab,
    handleActivateTab,
    handleCloseTabs,
    handleCloseOtherTabs,
  }
}
