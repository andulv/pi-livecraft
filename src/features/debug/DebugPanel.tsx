import type { ReactNode } from 'react'
import { Tooltip } from '../../components/Tooltip.tsx'
import { formatAgo } from './format.ts'
import './debug.css'

/** One headline number in the panel's summary strip. */
export interface DebugCell {
  label: string
  value: string
  tone?: string
  title?: string
}

export function DebugSummary({ cells }: { cells: DebugCell[] }) {
  return (
    <div className='debug-summary'>
      {cells.map((cell) => (
        <div key={cell.label}>
          <b>{cell.label}</b>
          <code className={cell.tone} title={cell.title ?? cell.value}>{cell.value}</code>
        </div>
      ))}
    </div>
  )
}

/**
 * Panel header shared by every debug panel: title, a subtitle that states how current the
 * numbers are, a pause toggle so a frozen state can be inspected, and a manual refresh.
 */
export function DebugHeader({
  intervalMs,
  onRefresh,
  onPauseChange,
  paused,
  refreshing,
  sampledAt,
  subtitle,
  title,
}: {
  intervalMs: number
  onRefresh: () => void
  onPauseChange: (paused: boolean) => void
  paused: boolean
  refreshing: boolean
  sampledAt: number | null
  subtitle: string
  title: string
}) {
  return (
    <>
      <div>
        <strong>{title}</strong>
        <span aria-live='polite' title={`${title} refreshes every ${intervalMs / 1000} seconds`}>
          {paused
            ? `${subtitle} · paused`
            : `${subtitle} · ${sampledAt === null ? 'reading' : `sampled ${formatAgo(sampledAt)}`}`}
        </span>
      </div>
      <div className='debug-header-tools'>
        <Tooltip label={paused ? 'Resume auto-refresh' : 'Pause auto-refresh'}>
          <button
            aria-label={paused
              ? `Resume ${title.toLowerCase()} refresh`
              : `Pause ${title.toLowerCase()} refresh`}
            aria-pressed={paused}
            className='debug-icon-button'
            onClick={() => onPauseChange(!paused)}
            type='button'
          >
            {paused ? '▶' : '⏸'}
          </button>
        </Tooltip>
        <Tooltip label='Refresh now'>
          <button
            aria-label={`Refresh ${title.toLowerCase()}`}
            className='debug-icon-button'
            disabled={refreshing}
            onClick={onRefresh}
            type='button'
          >
            ↻
          </button>
        </Tooltip>
      </div>
    </>
  )
}

/** A named block: one workspace's processes, or one group of counters. */
export function DebugGroup({
  badge,
  children,
  current,
  path,
  title,
  tools,
}: {
  badge?: number | string
  children: ReactNode
  current?: boolean
  path?: string
  title: string
  tools?: ReactNode
}) {
  return (
    <section className='debug-group'>
      <div className='debug-group-heading'>
        {path
          ? (
            <div>
              <h2 title={title}>{title}</h2>
              <code title={path}>{path}</code>
            </div>
          )
          : <h3 title={title}>{title}</h3>}
        {current && <span className='debug-tag'>current</span>}
        {badge !== undefined && <span className='debug-badge'>{badge}</span>}
        {tools}
      </div>
      {children}
    </section>
  )
}

export interface DebugCounter {
  label: string
  value: string
  tone?: string
  title?: string
}

/** Compact numeric table, e.g. snapshot stages or per-command RPC counters. */
export function DebugTable({
  columns,
  rows,
}: {
  columns: string[]
  rows: Array<Array<{ title?: string; tone?: string; value: string }>>
}) {
  return (
    <table className='debug-table'>
      <thead>
        <tr>
          {columns.map((column) => <th key={column} scope='col'>{column}</th>)}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, rowIndex) => (
          <tr key={rowIndex}>
            {row.map((cell, columnIndex) => (
              <td
                className={cell.tone}
                key={columns[columnIndex] ?? columnIndex}
                title={cell.title}
              >
                {cell.value}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Timestamped one-line records: recent operations, recent route events. */
export function DebugEvents(
  { items }: { items: Array<{ key: string; text: string; title?: string }> },
) {
  return (
    <ul className='debug-events'>
      {items.map((item) => (
        <li key={item.key} title={item.title ?? item.text}>
          <code>{item.text}</code>
        </li>
      ))}
    </ul>
  )
}

/** Label and right-aligned monospace value rows. */
export function DebugCounters({ rows }: { rows: DebugCounter[] }) {
  return (
    <div className='debug-rows'>
      {rows.map((row) => <FragmentRow key={row.label} {...row} />)}
    </div>
  )
}

function FragmentRow({ label, title, tone, value }: DebugCounter) {
  return (
    <>
      <span title={title ?? label}>{label}</span>
      <code className={tone} title={title}>{value}</code>
    </>
  )
}

/** Headline metric grid inside an expanded item. */
export function DebugMetrics({ items }: { items: DebugCounter[] }) {
  return (
    <dl className='debug-metrics'>
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd className={item.tone} title={item.title ?? item.value}>{item.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** One live thing the panel is inspecting: a Pi process, a browser instance. */
export function DebugItem({
  children,
  current,
  meta,
  metric,
  metricHint,
  state,
  tag,
  title,
}: {
  children?: ReactNode
  current?: boolean
  meta: string
  metric: string
  metricHint?: string
  state: string
  tag?: { label: string; tone?: string }
  title: string
}) {
  return (
    <details className={`debug-item${current ? ' current' : ''}`}>
      <summary>
        <StateDot state={state} />
        <span className='debug-item-name'>
          <strong title={title}>{title}</strong>
          <small title={meta}>{meta}</small>
        </span>
        {tag && <span className={`debug-tag${tag.tone ? ` ${tag.tone}` : ''}`}>{tag.label}</span>}
        <span className='debug-item-metric' title={metricHint}>
          <b>{metric}</b>
        </span>
        <span aria-hidden='true' className='debug-item-chevron'>›</span>
      </summary>
      {children && <div className='debug-item-body'>{children}</div>}
    </details>
  )
}

export function DebugSubheading({ badge, text }: { badge?: number | string; text: string }) {
  return (
    <div className='debug-subheading'>
      <span>{text}</span>
      {badge !== undefined && <span className='debug-badge'>{badge}</span>}
    </div>
  )
}

/** Owned children of an item: Chrome processes, per-command RPC counters. */
export function DebugList(
  { items }: {
    items: Array<{ key: string; meta?: string; title: string; tone?: string; value: string }>
  },
) {
  return (
    <ul className='debug-list'>
      {items.map((item) => (
        <li key={item.key}>
          <span className='debug-list-name'>
            <strong title={item.title}>{item.title}</strong>
            {item.meta && <small title={item.meta}>{item.meta}</small>}
          </span>
          <span className='debug-list-value' title={item.title}>
            <span className={item.tone}>{item.value}</span>
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Identity the user may need elsewhere: a path, an id, an endpoint. */
export function DebugValue({
  copied,
  label,
  onCopy,
  value,
}: {
  copied?: boolean
  label: string
  onCopy?: () => void
  value?: string
}) {
  return (
    <div className='debug-value'>
      <span>{label}</span>
      <code title={value}>{value ?? '—'}</code>
      {onCopy && (
        <button disabled={!value} onClick={onCopy} type='button'>
          {copied ? 'Copied' : 'Copy'}
        </button>
      )}
    </div>
  )
}

/** Panel footer actions; the same two-column 30 px grid in every debug panel. */
export function DebugActions({ children }: { children: ReactNode }) {
  return <div className='debug-actions'>{children}</div>
}

/** The one state vocabulary shared by process and browser rows. */
export function StateDot({ state }: { state: string }) {
  return <span aria-hidden='true' className={`debug-dot ${state}`} />
}

/** Narrow filter for sections that hold more than one source, e.g. backend vs manager. */
/** Narrow filter for a section that reports more than one source, e.g. backend vs manager. */
export function DebugChips({
  active,
  onSelect,
  options,
}: {
  active: string
  onSelect: (option: string) => void
  options: string[]
}) {
  return (
    <>
      {options.map((option) => (
        <button
          aria-pressed={option === active}
          className='debug-chip'
          key={option}
          onClick={() => onSelect(option)}
          type='button'
        >
          {option}
        </button>
      ))}
    </>
  )
}
