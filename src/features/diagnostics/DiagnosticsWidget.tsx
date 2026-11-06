import { useState } from 'react'
import type {
  DiagnosticsSnapshot,
  OperationsSnapshot,
  StabilitySnapshot,
} from '../../../shared/types.ts'
import { getDiagnostics } from '../../api.ts'
import {
  DebugChips,
  DebugCounters,
  DebugEvents,
  DebugGroup,
  DebugHeader,
  DebugSubheading,
  DebugSummary,
  DebugTable,
} from '../debug/DebugPanel.tsx'
import { budgetTone, formatBytes, formatDuration, formatUptime } from '../debug/format.ts'
import { useDebugSnapshot } from '../debug/useDebugSnapshot.ts'
import { WidgetLayout } from '../right-sidebar/WidgetLayout.tsx'

const pollIntervalMs = 5_000
/** Mirrors `slowOperationThresholdMs` on the server, where the ledger decides what is slow. */
const slowOperationMs = 1_000
const eventLoopNearMs = 50
const eventLoopOverMs = 150
/** Only events streams use the HTTP pool; Chrome allows six HTTP/1.1 connections per origin. */
const eventStreamNear = 5
const eventStreamOver = 6
const counterRows = 10
const stageRows = 8
const eventRows = 12

const managerUnavailableHint =
  'The manager is unreachable or runs a revision without operation diagnostics; '
  + 'restart it from the update notice when idle.'

/**
 * Shows the backend's bounded, content-free diagnostics: the headline budgets first, then
 * snapshot counters and stages, one operation ledger per process, and route counters. The
 * manager's ledger is read through the `diagnostics` action and shares this panel because both
 * ledgers explain the same refresh. Self-polling; holds no cross-feature state.
 */
export function DiagnosticsWidget() {
  const {
    data: snapshot,
    error,
    paused,
    refresh,
    refreshing,
    sampledAt,
    setPaused,
  } = useDebugSnapshot(getDiagnostics, {
    errorMessage: 'Could not read diagnostics.',
    intervalMs: pollIntervalMs,
  })
  const [operationsSource, setOperationsSource] = useState('Backend')

  return (
    <WidgetLayout
      header={
        <DebugHeader
          intervalMs={pollIntervalMs}
          onRefresh={() => void refresh(true)}
          onPauseChange={setPaused}
          paused={paused}
          refreshing={refreshing}
          sampledAt={sampledAt}
          subtitle={snapshot ? `Backend up ${formatUptime(snapshot.uptimeMs)}` : 'Reading…'}
          title='Diagnostics'
        />
      }
    >
      <div aria-busy={refreshing} className='debug-content'>
        {error && <p className='debug-error' role='alert'>{error}</p>}
        {!snapshot && !error && <p className='debug-empty'>Reading diagnostics…</p>}
        {snapshot
          && (
            <>
              <SummaryStrip snapshot={snapshot} />
              <SnapshotGroup snapshot={snapshot} />
              {snapshot.recentStages.length > 0 && <StagesGroup stages={snapshot.recentStages} />}
              <OperationsGroup
                onSourceChange={setOperationsSource}
                snapshot={snapshot}
                source={operationsSource}
              />
              <RequestsGroup snapshot={snapshot} />
            </>
          )}
      </div>
    </WidgetLayout>
  )
}

/** The numbers that decide whether anything below them is worth reading. */
function SummaryStrip({ snapshot }: { snapshot: DiagnosticsSnapshot }) {
  const latest = snapshot.stability.recent.at(-1)
  const streams = snapshot.stability.streams
  const openStreams = openStreamCount(streams)
  const worstLoopMs = snapshot.stability.recent.reduce(
    (worst, window) => Math.max(worst, window.loopMaxMs),
    0,
  )
  const slowOperations = [snapshot.operations, snapshot.managerOperations]
    .flatMap((ledger) => ledger ? Object.values(ledger.totals) : [])
    .filter((total) => total.maxMs >= slowOperationMs)
    .length
  const captureFps = latest
    ? Math.round(latest.browser.frames / (snapshot.stability.windowMs / 1_000))
    : 0
  return (
    <DebugSummary
      cells={[
        {
          label: 'Event loop p99 / max',
          title:
            'Event-loop delay in the latest sampling window; a stalled loop delays every refresh',
          tone: latest ? budgetTone(latest.loopMaxMs, eventLoopNearMs, eventLoopOverMs) : '',
          value: latest ? `${latest.loopP99Ms} / ${latest.loopMaxMs} ms` : '—',
        },
        {
          label: 'Worst (10 min)',
          title: 'Worst event-loop delay in the retained windows',
          tone: budgetTone(worstLoopMs, eventLoopNearMs, eventLoopOverMs),
          value: `${worstLoopMs} ms`,
        },
        {
          label: 'Open streams',
          title: 'Events streams hold an HTTP connection and are the only ones that can starve the '
            + 'six-per-origin pool; browser and terminal viewers are WebSockets, outside it. '
            + 'The tone judges events only; the breakdown and peak count every client.',
          tone: budgetTone(streams['events'], eventStreamNear, eventStreamOver),
          value: `${openStreams} (e${streams['events']}/w${streams['browser-socket']}/t${
            streams['terminal']
          }) · peak ${snapshot.stability.peakStreams}`,
        },
        {
          label: `Operations over ${slowOperationMs} ms`,
          title: 'Operation kinds whose slowest call reached the server slow-operation threshold',
          tone: budgetTone(slowOperations, 1, 4),
          value: String(slowOperations),
        },
        {
          label: 'Snapshot errors',
          tone: budgetTone(snapshot.errors, 1, 3),
          value: String(snapshot.errors),
        },
        {
          label: 'Browser capture',
          title: 'Observed browser-page screencasts in the latest window',
          value: latest
            ? `${captureFps} fps · ${latest.browser.viewers} viewer${
              latest.browser.viewers === 1 ? '' : 's'
            }`
            : '—',
        },
      ]}
    />
  )
}

function SnapshotGroup({ snapshot }: { snapshot: DiagnosticsSnapshot }) {
  const cacheReads = snapshot.cache.hits + snapshot.cache.misses
  return (
    <DebugGroup badge='since start' title='Snapshots'>
      <DebugCounters
        rows={[
          {
            label: 'Full',
            value: `${snapshot.snapshots.full} · ${formatBytes(snapshot.snapshots.fullBytes)}`,
          },
          {
            label: 'Delta',
            value: `${snapshot.snapshots.delta} · ${formatBytes(snapshot.snapshots.deltaBytes)}`,
          },
          { label: 'SSE opens', value: String(snapshot.sseOpens) },
          {
            label: 'Metadata cache',
            title: 'Workspace and session metadata answered from cache versus read again',
            tone: cacheReads > 0 && snapshot.cache.hits / cacheReads < 0.5
              ? 'debug-near'
              : 'debug-within',
            value: `${snapshot.cache.hits} hit / ${snapshot.cache.misses} miss`,
          },
        ]}
      />
    </DebugGroup>
  )
}

function StagesGroup({ stages }: { stages: DiagnosticsSnapshot['recentStages'] }) {
  return (
    <DebugGroup badge={Math.min(stages.length, stageRows)} title='Recent snapshot stages'>
      <DebugTable
        columns={['Mode', 'RPC', 'Build', 'Tpl', 'Total', 'Size']}
        rows={[...stages].reverse().slice(0, stageRows).map((stage) => [
          { value: stage.mode },
          {
            tone: budgetTone(stage.rpcMs, slowOperationMs, slowOperationMs * 4),
            value: formatDuration(stage.rpcMs),
          },
          { value: formatDuration(stage.buildMs) },
          { value: formatDuration(stage.templatesMs) },
          {
            tone: budgetTone(stage.totalMs, slowOperationMs, slowOperationMs * 4),
            value: formatDuration(stage.totalMs),
          },
          { value: formatBytes(stage.bytes) },
        ])}
      />
    </DebugGroup>
  )
}

/** One process's operation ledger: totals, triggers, and the newest entries. */
function OperationsGroup(
  { onSourceChange, snapshot, source }: {
    onSourceChange: (source: string) => void
    snapshot: DiagnosticsSnapshot
    source: string
  },
) {
  const manager = source === 'Manager'
  const operations: OperationsSnapshot | null = manager
    ? snapshot.managerOperations
    : snapshot.operations
  return (
    <DebugGroup
      badge={operations ? `${operations.inFlight} running` : 'offline'}
      title='Operations'
      tools={
        <DebugChips active={source} onSelect={onSourceChange} options={['Backend', 'Manager']} />
      }
    >
      {!operations
        ? <p className='debug-warning'>{managerUnavailableHint}</p>
        : Object.keys(operations.totals).length === 0
        ? <p className='debug-empty'>No operations recorded yet.</p>
        : (
          <>
            <DebugCounters
              rows={sortTotals(operations)
                .slice(0, counterRows)
                .map(([operation, totals]) => ({
                  label: operation,
                  title: `${operation} · ${totals.count} calls · average `
                    + `${Math.round(totals.totalMs / totals.count)} ms · max ${totals.maxMs} ms · `
                    + `${totals.failures} failed`,
                  tone: budgetTone(totals.maxMs, slowOperationMs, slowOperationMs * 4),
                  value: `${totals.count} · ${Math.round(totals.totalMs / totals.count)}`
                    + `/${totals.maxMs} ms`
                    + (totals.failures > 0 ? ` · ${totals.failures} failed` : ''),
                }))}
            />
            <DebugSubheading
              badge={Math.min(Object.keys(operations.triggers).length, counterRows)}
              text='Triggers'
            />
            <DebugCounters
              rows={Object
                .entries(operations.triggers)
                .sort((left, right) => right[1].operations - left[1].operations)
                .slice(0, counterRows)
                .map(([trigger, totals]) => ({
                  label: trigger,
                  title: `${totals.operations} operations from ${totals.requests} requests`,
                  value: `${totals.operations} / ${totals.requests} req`,
                }))}
            />
            <DebugSubheading
              badge={Math.min(operations.recent.length, eventRows)}
              text='Recent operations'
            />
            <DebugEvents
              items={[...operations.recent].reverse().slice(0, eventRows).map((operation) => ({
                key: String(operation.sequence),
                text: `${formatClock(operation.t)} ${formatDuration(operation.durationMs)} `
                  + `${operation.kind}:${operation.detail}${operation.ok ? '' : ' · failed'}`,
                title:
                  `${operation.kind}:${operation.detail} · ${operation.route} ← ${operation.cause}`,
              }))}
            />
          </>
        )}
    </DebugGroup>
  )
}

function sortTotals(
  operations: OperationsSnapshot,
): Array<[string, OperationsSnapshot['totals'][string]]> {
  return Object.entries(operations.totals).sort((left, right) => right[1].count - left[1].count)
}

function RequestsGroup({ snapshot }: { snapshot: DiagnosticsSnapshot }) {
  const routes = Object.entries(snapshot.requests).sort((left, right) => right[1] - left[1])
  if (routes.length === 0) return null
  const events = [...snapshot.recentEvents].reverse().slice(0, eventRows)
  return (
    <DebugGroup badge={routes.length} title='Requests'>
      <DebugCounters
        rows={routes.slice(0, counterRows).map(([route, count]) => ({
          label: route,
          value: String(count),
        }))}
      />
      {events.length > 0 && (
        <>
          <DebugSubheading badge={events.length} text='Recent route events' />
          <DebugEvents
            items={events.map((event) => ({
              key: String(event.sequence),
              text: `${formatClock(event.t)} ${event.kind}`
                + `${event.route ? ` ${event.route}` : ''}`
                + `${event.durationMs === undefined ? '' : ` ${formatDuration(event.durationMs)}`}`
                + `${event.bytes === undefined ? '' : ` · ${formatBytes(event.bytes)}`}`
                + `${event.ok ? '' : ' · failed'}`,
            }))}
          />
        </>
      )}
    </DebugGroup>
  )
}

function openStreamCount(streams: StabilitySnapshot['streams']): number {
  return streams['events'] + streams['browser-socket'] + streams['terminal']
}

function formatClock(time: number): string {
  return new Date(time).toLocaleTimeString()
}
