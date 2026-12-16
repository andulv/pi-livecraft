import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AgentProcessScan,
  BrowserWorkspaceSessions,
  PiProcessSnapshot,
} from '../../../shared/types.ts'
import { getBrowserWorkspaceSessions, getPiProcessSnapshot, scanAgentProcesses } from '../../api.ts'
import { useDocumentVisible } from '../browser/use-document-visible.ts'
import { PanelPoll } from '../debug/panel-poll.ts'
import { withoutProcesses } from './agent-process-groups.ts'
import {
  autoRefreshStorageKey,
  clampScanSeconds,
  readAutoRefresh,
  readScanSeconds,
  scanSecondsStorageKey,
} from './panel-controls.ts'
import { type CpuSample, cpuPercentFromDelta, piSessionKey } from './process-tree.ts'

export interface ProcessPanelState {
  snapshot: PiProcessSnapshot | null
  /** The last OS scan for processes agents launched; null until one has run. */
  scan: AgentProcessScan | null
  /** Browser sessions of every workspace, from the same discovery the Browser pane uses. */
  browsers: BrowserWorkspaceSessions[] | null
  scanSampledAt: number | null
  /** One slot per source: a missing browser CLI does not hide the process rows. */
  errors: { snapshot?: string; scan?: string; browsers?: string }
  refreshing: boolean
  sampledAt: number | null
  /** CPU share of one core per Pi session key, measured between two snapshots. */
  piCpuPercent: ReadonlyMap<string, number>
  autoRefresh: boolean
  intervalSeconds: number
  setAutoRefresh: (enabled: boolean) => void
  setIntervalSeconds: (seconds: number) => void
  refresh: (showProgress?: boolean) => Promise<void>
  /** Removes the pids a kill ended from the scan as displayed; nothing rescans implicitly. */
  dropScannedProcesses: (pids: readonly number[]) => void
  dropBrowser: (id: string) => void
}

const scanCause = 'processes:scan'
const browserCause = 'processes:browser-list'

/**
 * Reads the three sources of the Processes and sessions panel as one cycle: the manager's Pi
 * inventory, one OS scan for the processes agents launched, and browser discovery. The cycle runs
 * when the panel opens and then on the interval the user set, never while the document is hidden,
 * and a response from a superseded cycle is dropped. Each source keeps its own error slot and its
 * last good value, because one unavailable source (no Playwright CLI, a manager on an older
 * revision) must not empty the whole panel.
 */
export function useProcessPanelData(): ProcessPanelState {
  const [snapshot, setSnapshot] = useState<PiProcessSnapshot | null>(null)
  const [scan, setScan] = useState<AgentProcessScan | null>(null)
  const [browsers, setBrowsers] = useState<BrowserWorkspaceSessions[] | null>(
    null,
  )
  const browserRevision = useRef(0)
  const [scanSampledAt, setScanSampledAt] = useState<number | null>(null)
  const [errors, setErrors] = useState<{
    snapshot?: string
    scan?: string
    browsers?: string
  }>({})
  const [refreshing, setRefreshing] = useState(false)
  const [sampledAt, setSampledAt] = useState<number | null>(null)
  const [piCpuPercent, setPiCpuPercent] = useState<ReadonlyMap<string, number>>(
    new Map(),
  )
  const [autoRefreshEnabled, setAutoRefreshEnabled] = useState(() =>
    readAutoRefresh(localStorage.getItem(autoRefreshStorageKey))
  )
  const [seconds, setSeconds] = useState(() =>
    readScanSeconds(localStorage.getItem(scanSecondsStorageKey))
  )
  const documentVisible = useDocumentVisible()
  const [poll] = useState(() => new PanelPoll())
  // Current CPU needs the same pid in two samples; keyed by session, so a reassigned process
  // starts over instead of reporting the previous process's share.
  const samplesRef = useRef(new Map<string, CpuSample>())

  const refresh = useCallback(async (showProgress = false): Promise<void> => {
    const cycle = poll.start(showProgress)
    if (!cycle) return
    if (showProgress) setRefreshing(true)
    const revision = browserRevision.current
    const publish = async <T>(
      source: keyof ProcessPanelState['errors'],
      read: Promise<T>,
      update: (value: T) => void,
      fallback: string,
    ): Promise<void> => {
      let value: T
      try {
        value = await read
      } catch (reason) {
        if (poll.current(cycle)) {
          setErrors(previous => ({ ...previous, [source]: messageOf(reason, fallback) }))
        }
        return
      }
      if (!poll.current(cycle)) return
      update(value)
      setErrors(previous => previous[source] ? { ...previous, [source]: undefined } : previous)
    }

    const publishSnapshot = (snapshot: PiProcessSnapshot): void => {
      const previous = samplesRef.current
      const samples = new Map<string, CpuSample>()
      const percents = new Map<string, number>()
      const at = snapshot.sampledAt
      for (const process of snapshot.processes) {
        if (process.cpuSeconds === undefined) continue
        const key = piSessionKey(process)
        const current: CpuSample = {
          at,
          cpuSeconds: process.cpuSeconds,
          pid: process.pid,
        }
        const percent = cpuPercentFromDelta(previous.get(key), current)
        if (percent !== undefined) percents.set(key, percent)
        samples.set(key, current)
      }
      samplesRef.current = samples
      setPiCpuPercent(percents)
      setSnapshot(snapshot)
      setSampledAt(at)
    }

    await Promise.all([
      publish(
        'snapshot',
        getPiProcessSnapshot(),
        publishSnapshot,
        'Could not read Pi process diagnostics.',
      ),
      publish('scan', scanAgentProcesses(scanCause), scan => {
        setScan(scan)
        setScanSampledAt(scan.sampledAt)
      }, 'Could not scan for agent processes.'),
      publish('browsers', getBrowserWorkspaceSessions(browserCause), value => {
        if (revision === browserRevision.current) setBrowsers(value)
      }, 'Could not list browser sessions.'),
    ])
    if (poll.finish(cycle)) setRefreshing(false)
  }, [poll])

  useEffect(() => {
    if (!documentVisible) return
    void refresh(true)
    if (!autoRefreshEnabled) return
    const timer = window.setInterval(
      () => void refresh(),
      clampScanSeconds(seconds) * 1000,
    )
    return () => window.clearInterval(timer)
  }, [autoRefreshEnabled, documentVisible, refresh, seconds])

  const setAutoRefresh = useCallback((enabled: boolean): void => {
    setAutoRefreshEnabled(enabled)
    localStorage.setItem(autoRefreshStorageKey, enabled ? '1' : '0')
  }, [])

  const dropScannedProcesses = useCallback((pids: readonly number[]): void => {
    setScan((current) => (current ? withoutProcesses(current, pids) : current))
  }, [])

  const dropBrowser = useCallback((id: string): void => {
    browserRevision.current++
    setBrowsers(current =>
      current?.map(group => ({
        ...group,
        sessions: group.sessions.filter(session => session.id !== id),
      })) ?? null
    )
  }, [])

  const setIntervalSeconds = useCallback((value: number): void => {
    const clamped = clampScanSeconds(value)
    setSeconds(clamped)
    localStorage.setItem(scanSecondsStorageKey, String(clamped))
  }, [])

  return {
    autoRefresh: autoRefreshEnabled,
    browsers,
    dropBrowser,
    errors,
    intervalSeconds: seconds,
    piCpuPercent,
    refresh,
    refreshing,
    sampledAt,
    scan,
    scanSampledAt,
    dropScannedProcesses,
    setAutoRefresh,
    setIntervalSeconds,
    snapshot,
  }
}

function messageOf(reason: unknown, fallback: string): string {
  return reason instanceof Error ? reason.message : fallback
}
