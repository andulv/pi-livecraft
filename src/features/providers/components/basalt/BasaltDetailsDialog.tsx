import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  BasaltDetails,
  BasaltGpu,
  BasaltLogLine,
  BasaltRequestRow,
} from '../../../../../shared/basalt-details.ts'
import {
  formatBytes,
  formatClock,
  formatDuration,
  formatPercentValue,
  formatTokens,
  liveSummary,
} from './basalt-format.ts'
import { type BasaltDetailsReader, useBasaltDetails } from './useBasaltDetails.ts'

export type BasaltDetailsTab = 'requests' | 'performance' | 'hardware' | 'log'

const tabs: { id: BasaltDetailsTab; label: string }[] = [
  { id: 'requests', label: 'Requests' },
  { id: 'performance', label: 'Performance & cache' },
  { id: 'hardware', label: 'Engine & hardware' },
  { id: 'log', label: 'Log' },
]

/**
 * Basalt server details in a dialog, read live while it is open: every 3 s, or every 5 s with
 * the log. Shows request metadata only; Basalt's request contents never leave the server.
 */
export function BasaltDetailsDialog(
  { initialTab, onClose, read, statusUrl }: {
    initialTab: BasaltDetailsTab
    onClose: () => void
    read: BasaltDetailsReader
    statusUrl: string
  },
) {
  const [tab, setTab] = useState(initialTab)
  const closeRef = useRef<HTMLButtonElement>(null)
  const { report, error, loading } = useBasaltDetails(read, {
    enabled: true,
    intervalMs: tab === 'log' ? 5000 : 3000,
    log: tab === 'log',
    cause: tab === 'log' ? 'basalt:dialog-log' : 'basalt:dialog',
  })
  const details = report?.details

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    return () => previous?.focus()
  }, [])

  return createPortal(
    <div
      className='settings-backdrop basalt-dialog-backdrop'
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        aria-labelledby='basalt-dialog-title'
        aria-modal='true'
        className='settings-panel basalt-dialog'
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          onClose()
        }}
        role='dialog'
      >
        <header>
          <div className='basalt-dialog-title'>
            <span>
              Basalt{details?.status.model ? ` · ${details.status.model}` : ''}
              {report && ` · updated ${formatClock(report.fetchedAt)}`}
              {loading && !report && ' · loading…'}
            </span>
            <h2 id='basalt-dialog-title'>
              {liveSummary(details?.live) ?? (details ? 'Idle' : 'Server details')}
            </h2>
          </div>
          <div className='basalt-dialog-actions'>
            <a href={statusUrl} rel='noopener' target='_blank'>Status page</a>
            <button aria-label='Close' onClick={onClose} ref={closeRef} type='button'>×</button>
          </div>
        </header>
        <div className='settings-tab-bar' role='tablist'>
          {tabs.map((item) => (
            <button
              aria-selected={tab === item.id}
              key={item.id}
              onClick={() => setTab(item.id)}
              role='tab'
              type='button'
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className='basalt-dialog-content' role='tabpanel'>
          {error && <p className='quota-error' role='status'>{error}</p>}
          {!details && !error && <p className='basalt-dialog-empty'>Reading Basalt…</p>}
          {details && tab === 'requests' && <RequestsView details={details} />}
          {details && tab === 'performance' && <PerformanceView details={details} />}
          {details && tab === 'hardware' && <HardwareView details={details} />}
          {details && tab === 'log' && <LogView lines={details.log ?? []} />}
        </div>
      </section>
    </div>,
    document.body,
  )
}

function RequestsView({ details }: { details: BasaltDetails }) {
  const rows = [...details.requests].sort((left, right) => right.time - left.time)
  return (
    <>
      <dl className='basalt-facts'>
        <Fact label='Best prompt read' value={speed(details.best.prefillTokensPerSecond)} />
        <Fact label='Best decode' value={speed(details.best.decodeTokensPerSecond)} />
        <Fact label='Recent requests' value={`${rows.length}`} />
      </dl>
      {rows.length === 0
        ? <p className='basalt-dialog-empty'>No finished requests yet.</p>
        : (
          <div className='basalt-table-scroll'>
            <table className='basalt-table'>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Prompt</th>
                  <th>Cached</th>
                  <th>Output</th>
                  <th>Read</th>
                  <th>Decode</th>
                  <th>First token</th>
                  <th>Drafts</th>
                  <th>Experts</th>
                  <th>End</th>
                </tr>
              </thead>
              <tbody>{rows.map((row) => <RequestRow key={row.id} row={row} />)}</tbody>
            </table>
          </div>
        )}
    </>
  )
}

function RequestRow({ row }: { row: BasaltRequestRow }) {
  const cached = row.promptTokens && row.reusedTokens !== undefined
    ? row.reusedTokens / row.promptTokens
    : undefined
  return (
    <tr title={`${row.id} · ${row.path}`}>
      <td>{formatClock(row.time)}</td>
      <td>{tokens(row.promptTokens)}</td>
      <td>{cached === undefined ? '–' : formatPercentValue(cached)}</td>
      <td>{tokens(row.outputTokens)}</td>
      <td>{row.promptMs === undefined ? '–' : formatDuration(row.promptMs)}</td>
      <td>{speed(row.decodeTokensPerSecond)}</td>
      <td>{row.ttftSeconds === undefined ? '–' : formatDuration(row.ttftSeconds * 1000)}</td>
      <td>
        {row.draftsOffered
          ? formatPercentValue((row.draftsAccepted ?? 0) / row.draftsOffered)
          : '–'}
      </td>
      <td>{row.expertHitRate === undefined ? '–' : formatPercentValue(row.expertHitRate)}</td>
      <td>{row.finish ?? '–'}</td>
    </tr>
  )
}

function PerformanceView({ details }: { details: BasaltDetails }) {
  const totals = details.totals
  const offered = details.requests.reduce((sum, row) => sum + (row.draftsOffered ?? 0), 0)
  const accepted = details.requests.reduce((sum, row) => sum + (row.draftsAccepted ?? 0), 0)
  return (
    <>
      <section className='basalt-dialog-section'>
        <h3>Decode speed, last {details.speedHistory.length} s</h3>
        <SpeedChart samples={details.speedHistory} />
      </section>
      {totals && (
        <section className='basalt-dialog-section'>
          <h3>Since {new Date(totals.since).toLocaleString(navigator.language)}</h3>
          <dl className='basalt-facts'>
            <Fact label='Requests' value={`${totals.requests}`} />
            <Fact label='Prompt tokens' value={formatTokens(totals.promptTokens)} />
            <Fact
              label='From cache'
              value={totals.promptTokens
                ? formatPercentValue(totals.reusedTokens / totals.promptTokens)
                : '–'}
            />
            <Fact label='Cache written' value={formatTokens(totals.writtenTokens)} />
            <Fact label='Reading prompts' value={formatDuration(totals.promptMs)} />
            <Fact label='Generating' value={formatDuration(totals.decodeMs)} />
          </dl>
        </section>
      )}
      <section className='basalt-dialog-section'>
        <h3>Conversation cache and drafts</h3>
        <dl className='basalt-facts'>
          {details.conversation && (
            <>
              <Fact label='Parked conversations' value={`${details.conversation.parked}`} />
              <Fact label='Parked size' value={formatBytes(details.conversation.bytes)} />
              <Fact label='Evictions' value={`${details.conversation.evictions}`} />
              <Fact label='Refused' value={`${details.conversation.refused}`} />
            </>
          )}
          <Fact
            label='Drafts accepted (recent)'
            value={offered ? formatPercentValue(accepted / offered) : '–'}
          />
          <Fact
            label='Draft length'
            value={details.engine.speculativeTokens === undefined
              ? '–'
              : `up to ${details.engine.speculativeTokens} tokens`}
          />
        </dl>
      </section>
    </>
  )
}

function HardwareView({ details }: { details: BasaltDetails }) {
  const { engine, hardware } = details
  return (
    <>
      <section className='basalt-dialog-section'>
        <h3>Engine</h3>
        <dl className='basalt-facts'>
          <Fact
            label='Version'
            value={engine.version
              ? `${engine.version}${engine.commit ? ` (${engine.commit})` : ''}`
              : '–'}
          />
          <Fact label='Weights' value={engine.quant ?? '–'} />
          <Fact label='KV cache' value={engine.kv ?? '–'} />
          <Fact label='Context' value={tokens(engine.context)} />
          <Fact
            label='Slots'
            value={engine.batchSlots === undefined
              ? '–'
              : `${engine.batchSlots}`}
          />
          <Fact
            label='GPU expert cache'
            value={engine.expertCacheMib === undefined
              ? '–'
              : `${formatBytes(engine.expertCacheMib * 1024 ** 2)}${
                engine.expertSlots && engine.expertTotal
                  ? ` · ${engine.expertSlots} of ${engine.expertTotal} experts`
                  : ''
              }`}
          />
          <Fact
            label='Conversation cache'
            value={engine.conversationCacheMib === undefined
              ? '–'
              : `${formatBytes(engine.conversationCacheMib * 1024 ** 2)}${
                engine.conversationCacheSlots ? ` · ${engine.conversationCacheSlots} slots` : ''
              }`}
          />
        </dl>
      </section>
      {hardware.gpus.map((gpu, index) => <GpuSection gpu={gpu} key={`${gpu.name}-${index}`} />)}
      <section className='basalt-dialog-section'>
        <h3>{hardware.cpuName ?? 'System'}</h3>
        {hardware.ramUsedBytes !== undefined && hardware.ramTotalBytes
          ? (
            <Meter
              label='RAM'
              value={`${formatBytes(hardware.ramUsedBytes)} / ${
                formatBytes(hardware.ramTotalBytes)
              }`}
              fraction={hardware.ramUsedBytes / hardware.ramTotalBytes}
            />
          )
          : null}
        <dl className='basalt-facts'>
          <Fact
            label='CPU'
            value={hardware.cpuPercent === undefined ? '–' : `${Math.round(hardware.cpuPercent)} %`}
          />
          <Fact
            label='Cores'
            value={hardware.cores
              ? `${hardware.cores}${hardware.threads ? ` · ${hardware.threads} threads` : ''}`
              : '–'}
          />
          <Fact label='RAM: experts' value={bytes(hardware.ramExpertsBytes)} />
          <Fact label='RAM: page cache' value={bytes(hardware.ramPageCacheBytes)} />
          <Fact label='RAM: other' value={bytes(hardware.ramOtherBytes)} />
          <Fact
            label='Driver'
            value={hardware.driver
              ? `${hardware.driver}${hardware.cuda ? ` · CUDA ${hardware.cuda}` : ''}`
              : '–'}
          />
        </dl>
      </section>
    </>
  )
}

function GpuSection({ gpu }: { gpu: BasaltGpu }) {
  return (
    <section className='basalt-dialog-section'>
      <h3>{gpu.name}</h3>
      {gpu.memUsedBytes !== undefined && gpu.memTotalBytes
        ? (
          <Meter
            label='Memory'
            value={`${formatBytes(gpu.memUsedBytes)} / ${formatBytes(gpu.memTotalBytes)}`}
            fraction={gpu.memUsedBytes / gpu.memTotalBytes}
          />
        )
        : null}
      {gpu.utilPercent !== undefined && (
        <Meter
          label='Load'
          value={`${gpu.utilPercent} %`}
          fraction={gpu.utilPercent / 100}
        />
      )}
      <dl className='basalt-facts'>
        <Fact
          label='Temperature'
          value={gpu.temperatureC === undefined ? '–' : `${gpu.temperatureC} °C`}
        />
        <Fact
          label='Power'
          value={gpu.powerW === undefined
            ? '–'
            : `${Math.round(gpu.powerW)} W${
              gpu.powerLimitW ? ` of ${Math.round(gpu.powerLimitW)} W` : ''
            }`}
        />
        <Fact label='Link' value={gpu.pcie ?? '–'} />
      </dl>
    </section>
  )
}

/** Newest lines at the bottom, scrolled into view as new ones arrive unless the reader scrolled up. */
function LogView({ lines }: { lines: BasaltLogLine[] }) {
  const listRef = useRef<HTMLOListElement>(null)
  const pinnedRef = useRef(true)
  const last = lines.at(-1)?.id
  useEffect(() => {
    const list = listRef.current
    if (list && pinnedRef.current) list.scrollTop = list.scrollHeight
  }, [last])
  if (lines.length === 0) return <p className='basalt-dialog-empty'>No log lines yet.</p>
  return (
    <ol
      className='basalt-log'
      onScroll={(event) => {
        const list = event.currentTarget
        pinnedRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 24
      }}
      ref={listRef}
    >
      {lines.map((line) => (
        <li className={`basalt-log-${line.level}`} key={line.id}>
          <time>{formatClock(line.time)}</time>
          <span>{line.message}</span>
        </li>
      ))}
    </ol>
  )
}

function SpeedChart({ samples }: { samples: number[] }) {
  if (samples.length < 2) return <p className='basalt-dialog-empty'>No samples yet.</p>
  if (samples.every((sample) => sample === 0)) {
    return <p className='basalt-dialog-empty'>Nothing decoded in this window.</p>
  }
  const max = Math.max(...samples)
  const points = samples
    .map((sample, index) => `${(index / (samples.length - 1)) * 100},${40 - (sample / max) * 36}`)
    .join(' ')
  const latest = samples.at(-1) ?? 0
  return (
    <div className='basalt-chart'>
      <svg
        aria-label={`Decode speed, now ${Math.round(latest)} tokens per second, peak ${
          Math.round(max)
        }`}
        preserveAspectRatio='none'
        role='img'
        viewBox='0 0 100 40'
      >
        <polyline points={points} vectorEffect='non-scaling-stroke' />
      </svg>
      <span>now {Math.round(latest)} tok/s · peak {Math.round(max)} tok/s</span>
    </div>
  )
}

function Meter({ fraction, label, value }: { fraction: number; label: string; value: string }) {
  const percent = Math.min(100, Math.max(0, fraction * 100))
  return (
    <div className='basalt-meter'>
      <div>
        <span>{label}</span>
        <b>{value}</b>
      </div>
      <progress aria-label={`${label}: ${value}`} max={100} value={percent} />
    </div>
  )
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd title={value}>{value}</dd>
    </div>
  )
}

function tokens(value: number | undefined): string {
  return value === undefined ? '–' : formatTokens(value)
}

function bytes(value: number | undefined): string {
  return value === undefined ? '–' : formatBytes(value)
}

function speed(value: number | undefined): string {
  return value === undefined ? '–' : `${Math.round(value)} tok/s`
}
