import { isObject } from '../../../shared/is-object.ts'

/**
 * The viewer pane is one ordered strip of tabs. Each tab has a stable string ID that also
 * says what it shows:
 *
 * - `file:<relative path>` — a workspace file
 * - `git:<commit|working-tree>:<path>` — a Git diff, runtime-only because it goes stale
 * - `terminal:<terminal id>` — one embedded shell; several may be open
 * - `browser` — the workspace's browser viewer
 * - `atlas` — the workspace's Atlas map
 */
export type PaneView =
  | { kind: 'file'; path: string }
  | { kind: 'git-diff'; id: string }
  | { kind: 'browser' }
  | { kind: 'terminal'; terminalId: string }
  | { kind: 'atlas' }

export const browserTabId = 'browser'
export const atlasTabId = 'atlas'

export function fileTabId(path: string): string {
  return `file:${path}`
}

export function terminalTabId(terminalId: string): string {
  return `terminal:${terminalId}`
}

/** What a tab ID shows; null for an unknown kind. */
export function paneViewOf(tabId: string): PaneView | null {
  if (tabId.startsWith('file:')) return { kind: 'file', path: tabId.slice(5) }
  if (tabId.startsWith('git:')) return { kind: 'git-diff', id: tabId }
  if (tabId.startsWith('terminal:')) return { kind: 'terminal', terminalId: tabId.slice(9) }
  if (tabId === browserTabId) return { kind: 'browser' }
  if (tabId === atlasTabId) return { kind: 'atlas' }
  return null
}

/** A Git diff tab's content is deliberately runtime-only: diffs can be stale after reload. */
export interface GitDiffTab {
  id: string
  path: string
  commitHash?: string
  diff: string
  before: string
  beforeAvailable: boolean
  after: string
  afterAvailable: boolean
}

export interface WorkspaceViewerState {
  /** Every open tab, in strip order. */
  tabIds: string[]
  /** Content of the open `git:` tabs. */
  gitDiffTabs: GitDiffTab[]
  /** The unpinned file or diff tab that the next single-clicked file replaces. */
  previewTabId: string | null
  activeTabId: string | null
  touchedAt: number
}

interface PersistedDocument {
  version: 2
  workspaces: Record<string, PersistedWorkspaceEntry>
}

interface PersistedWorkspaceEntry {
  tabIds: string[]
  previewTabId: string | null
  activeTabId: string | null
  touchedAt: number
}

/** Version 1 kept files and the singleton tool tabs apart; read once to migrate. */
interface LegacyWorkspaceEntry {
  openFilePaths: string[]
  previewTabId?: string | null
  activeView: { kind?: unknown; path?: unknown; terminalId?: unknown } | null
  browserOpen: boolean
  terminalOpen: boolean
  atlasOpen?: boolean
  touchedAt: number
}

export const STORAGE_KEY = 'pi-livecraft.workspace-viewer-state'
const MAX_WORKSPACES = 24
const MAX_TABS = 60

export function defaultViewerState(): WorkspaceViewerState {
  return {
    tabIds: [],
    gitDiffTabs: [],
    previewTabId: null,
    activeTabId: null,
    touchedAt: Date.now(),
  }
}

function touch(
  state: WorkspaceViewerState,
  changes: Partial<WorkspaceViewerState>,
): WorkspaceViewerState {
  return { ...state, ...changes, touchedAt: Date.now() }
}

/** The active tab's view, or null when nothing is open. */
export function activeViewOf(state: WorkspaceViewerState): PaneView | null {
  return state.activeTabId ? paneViewOf(state.activeTabId) : null
}

/**
 * Puts a file or diff tab in the strip as the single replaceable preview: it takes the
 * current preview tab's place, or goes at the end.
 */
function placePreview(state: WorkspaceViewerState, tabId: string): string[] {
  const previewIndex = state.previewTabId ? state.tabIds.indexOf(state.previewTabId) : -1
  if (previewIndex < 0) return [...state.tabIds, tabId]
  return state.tabIds.map((candidate, index) => index === previewIndex ? tabId : candidate)
}

/** Opens a file as the single replaceable preview unless it is already open. */
export function openFile(state: WorkspaceViewerState, path: string): WorkspaceViewerState {
  const tabId = fileTabId(path)
  if (state.tabIds.includes(tabId)) return touch(state, { activeTabId: tabId })
  return touch(state, {
    tabIds: placePreview(state, tabId),
    gitDiffTabs: state.gitDiffTabs.filter((tab) => tab.id !== state.previewTabId),
    previewTabId: tabId,
    activeTabId: tabId,
  })
}

/** Opens a Git diff as the single replaceable preview. */
export function openGitDiff(
  state: WorkspaceViewerState,
  path: string,
  diff: string,
  before: string,
  beforeAvailable: boolean,
  after: string,
  afterAvailable: boolean,
  commitHash?: string,
): WorkspaceViewerState {
  const id = `git:${commitHash ?? 'working-tree'}:${path}`
  if (state.tabIds.includes(id)) return touch(state, { activeTabId: id })
  return touch(state, {
    tabIds: placePreview(state, id),
    gitDiffTabs: [
      ...state.gitDiffTabs.filter((tab) => tab.id !== state.previewTabId),
      { id, path, commitHash, diff, before, beforeAvailable, after, afterAvailable },
    ],
    previewTabId: id,
    activeTabId: id,
  })
}

export function pinTab(state: WorkspaceViewerState, id: string): WorkspaceViewerState {
  return state.previewTabId === id ? touch(state, { previewTabId: null }) : state
}

/** Opens a terminal, browser, or Atlas tab at the end of the strip, or switches to it. */
export function openTab(state: WorkspaceViewerState, tabId: string): WorkspaceViewerState {
  if (state.tabIds.includes(tabId)) return touch(state, { activeTabId: tabId })
  return touch(state, { tabIds: [...state.tabIds, tabId], activeTabId: tabId })
}

export function activateTab(state: WorkspaceViewerState, tabId: string): WorkspaceViewerState {
  if (!state.tabIds.includes(tabId) || state.activeTabId === tabId) return state
  return touch(state, { activeTabId: tabId })
}

/**
 * Closes tabs. When the active tab goes, its right-hand neighbour takes over, else the
 * nearest one to its left, the way editors behave.
 */
export function closeTabs(
  state: WorkspaceViewerState,
  closing: readonly string[],
): WorkspaceViewerState {
  const closed = new Set(closing.filter((tabId) => state.tabIds.includes(tabId)))
  if (closed.size === 0) return state
  const tabIds = state.tabIds.filter((tabId) => !closed.has(tabId))
  let activeTabId = state.activeTabId
  if (activeTabId !== null && closed.has(activeTabId)) {
    const index = state.tabIds.indexOf(activeTabId)
    activeTabId = state.tabIds.slice(index + 1).find((tabId) => !closed.has(tabId))
      ?? state.tabIds.slice(0, index).reverse().find((tabId) => !closed.has(tabId))
      ?? null
  }
  return touch(state, {
    tabIds,
    gitDiffTabs: state.gitDiffTabs.filter((tab) => !closed.has(tab.id)),
    previewTabId: state.previewTabId && closed.has(state.previewTabId) ? null : state.previewTabId,
    activeTabId,
  })
}

export function closeTab(state: WorkspaceViewerState, tabId: string): WorkspaceViewerState {
  return closeTabs(state, [tabId])
}

/** Every tab except `tabId`; `tabId` becomes active. */
export function closeOtherTabs(state: WorkspaceViewerState, tabId: string): WorkspaceViewerState {
  return activateTab(
    closeTabs(state, state.tabIds.filter((candidate) => candidate !== tabId)),
    tabId,
  )
}

/** Every tab after `tabId` in strip order. */
export function tabsToTheRight(state: WorkspaceViewerState, tabId: string): string[] {
  const index = state.tabIds.indexOf(tabId)
  return index < 0 ? [] : state.tabIds.slice(index + 1)
}

export function readPersistedStates(raw: string | null): Record<string, WorkspaceViewerState> {
  if (raw === null) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isObject(parsed) || !isObject(parsed.workspaces)) return {}
    const restore = parsed.version === 2
      ? restoreEntry
      : parsed.version === 1
      ? restoreLegacyEntry
      : null
    if (!restore) return {}
    return Object.fromEntries(
      Object
        .entries(parsed.workspaces as Record<string, unknown>)
        .map(([key, entry]) => [key, restore(entry)] as const)
        .filter((entry): entry is readonly [string, WorkspaceViewerState] => entry[1] !== null)
        .sort(([, left], [, right]) => right.touchedAt - left.touchedAt)
        .slice(0, MAX_WORKSPACES),
    )
  } catch {
    return {}
  }
}

function restoreEntry(raw: unknown): WorkspaceViewerState | null {
  if (!isObject(raw)) return null
  const entry = raw as Partial<PersistedWorkspaceEntry>
  if (!Array.isArray(entry.tabIds)) return null
  const tabIds = [...new Set(entry.tabIds.filter(isRestorableTabId))].slice(0, MAX_TABS)
  return {
    tabIds,
    gitDiffTabs: [],
    previewTabId: typeof entry.previewTabId === 'string' && tabIds.includes(entry.previewTabId)
      ? entry.previewTabId
      : null,
    activeTabId: typeof entry.activeTabId === 'string' && tabIds.includes(entry.activeTabId)
      ? entry.activeTabId
      : null,
    touchedAt: validTime(entry.touchedAt),
  }
}

/** Version 1: files first, then browser, the single `main` terminal, and Atlas. */
function restoreLegacyEntry(raw: unknown): WorkspaceViewerState | null {
  if (!isObject(raw)) return null
  const entry = raw as Partial<LegacyWorkspaceEntry>
  if (!Array.isArray(entry.openFilePaths)) return null
  const terminalId = isObject(entry.activeView) && typeof entry.activeView.terminalId === 'string'
    ? entry.activeView.terminalId
    : 'main'
  const tabIds = [
    ...entry.openFilePaths.filter(isValidRelativePath).map(fileTabId),
    ...(entry.browserOpen === true ? [browserTabId] : []),
    ...(entry.terminalOpen === true ? [terminalTabId(terminalId)] : []),
    ...(entry.atlasOpen === true ? [atlasTabId] : []),
  ]
  const view = entry.activeView
  const activeTabId = !isObject(view)
    ? null
    : view.kind === 'file' && typeof view.path === 'string'
    ? fileTabId(view.path)
    : view.kind === 'browser'
    ? browserTabId
    : view.kind === 'terminal'
    ? terminalTabId(terminalId)
    : view.kind === 'atlas'
    ? atlasTabId
    : null
  return restoreEntry({
    tabIds,
    previewTabId: entry.previewTabId ?? null,
    activeTabId,
    touchedAt: entry.touchedAt,
  })
}

export function writePersistedStates(states: Record<string, WorkspaceViewerState>): string {
  const workspaces: Record<string, PersistedWorkspaceEntry> = {}
  for (
    const [key, state] of Object
      .entries(states)
      .sort(([, a], [, b]) => b.touchedAt - a.touchedAt)
      .slice(0, MAX_WORKSPACES)
  ) {
    const tabIds = state.tabIds.filter(isRestorableTabId).slice(0, MAX_TABS)
    workspaces[key] = {
      tabIds,
      previewTabId: state.previewTabId && tabIds.includes(state.previewTabId)
        ? state.previewTabId
        : null,
      activeTabId: state.activeTabId && tabIds.includes(state.activeTabId)
        ? state.activeTabId
        : null,
      touchedAt: state.touchedAt,
    }
  }
  return JSON.stringify({ version: 2, workspaces } satisfies PersistedDocument)
}

/** Diffs are runtime-only; everything else survives a reload. */
function isRestorableTabId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const view = paneViewOf(value)
  if (!view || view.kind === 'git-diff') return false
  if (view.kind === 'file') return isValidRelativePath(view.path)
  if (view.kind === 'terminal') return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(view.terminalId)
  return true
}

function validTime(value: unknown): number {
  return typeof value === 'number' && value > 0 ? value : 0
}

function isValidRelativePath(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  return trimmed !== '' && !trimmed.startsWith('/') && !trimmed.startsWith('\\')
    && !trimmed.split(/[\\/]/).some((segment) => segment === '..' || segment === '.')
}
