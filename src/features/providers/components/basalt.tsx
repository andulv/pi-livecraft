import { useState } from 'react'
import type { BasaltQuotaSnapshot, BasaltServerStatus } from '../../../../shared/types.ts'
import type { ProviderComponentProps } from '../provider-components.ts'
import { formatNow, formatPercent } from '../quota/quota-format.ts'
import { QuotaBar, QuotaReading } from '../quota/QuotaParts.tsx'
import { BasaltDetailsDialog, type BasaltDetailsTab } from './basalt/BasaltDetailsDialog.tsx'
import { liveSummary } from './basalt/basalt-format.ts'
import { type BasaltDetailsReader, useBasaltDetails } from './basalt/useBasaltDetails.ts'

/**
 * Self-hosted Basalt server: its state and model, GPU memory, and request load. It has no
 * usage limits, so the bars show load progress and memory rather than quota use.
 */
export default function Basalt({ onBasaltDetails, quotas }: ProviderComponentProps) {
  if (!quotas?.basalt) return null
  return <BasaltStatus provider={quotas.basalt} readDetails={onBasaltDetails} />
}

function BasaltStatus(
  { provider, readDetails }: { provider: BasaltQuotaSnapshot; readDetails?: BasaltDetailsReader },
) {
  const [dialogTab, setDialogTab] = useState<BasaltDetailsTab | null>(null)
  // The card reads live details once per quota report, then every 5 s while Basalt is busy.
  const { report } = useBasaltDetails(readDetails, {
    enabled: Boolean(readDetails) && dialogTab === null,
    intervalMs: 5000,
    whileBusyOnly: true,
    trigger: provider.updatedAt,
    cause: 'basalt:card-live',
  })
  const reported = provider.data[0]
  const fresh = report?.details && report.fetchedAt > (provider.updatedAt ?? 0)
    ? report.details
    : undefined
  const status = fresh ? fresh.status : reported
  const live = liveSummary(fresh?.live)
  const others = status?.models.filter((model) => model.id !== status.model) ?? []
  return (
    <QuotaReading provider={provider}>
      {status && (
        <>
          <div className='quota-row'>
            <div className='quota-row-copy'>
              <strong title={status.model}>{status.swap?.to ?? status.model ?? 'No model'}</strong>
              <b className={basaltStateClass(status.state)}>{basaltStateLabel(status)}</b>
            </div>
            {live && <small className='quota-row-note quota-basalt-live'>{live}</small>}
            {status.state === 'loading' && status.loadPercent !== undefined && (
              <QuotaBar
                label={`${formatPercent(status.loadPercent)} loaded`}
                value={status.loadPercent}
              />
            )}
            {status.swap && (
              <small className='quota-row-note'>
                {status.swap.from ? `Swapping from ${status.swap.from}` : 'Loading'}
                {status.swap.waiting > 0 && ` · ${status.swap.waiting} waiting`}
              </small>
            )}
          </div>
          {status.gpu && status.gpu.totalMib > 0 && (
            <div className='quota-row'>
              <div className='quota-row-copy'>
                <strong>GPU memory</strong>
                <b>{formatGib(status.gpu.usedMib)} / {formatGib(status.gpu.totalMib)} GiB</b>
              </div>
              <QuotaBar
                label={`${formatGib(status.gpu.usedMib)} of ${
                  formatGib(status.gpu.totalMib)
                } GiB used`}
                value={(status.gpu.usedMib / status.gpu.totalMib) * 100}
              />
              <small className='quota-row-note'>
                {[
                  status.gpu.name,
                  status.gpu.utilPercent === undefined
                    ? undefined
                    : `${status.gpu.utilPercent} % busy`,
                  status.gpu.temperatureC === undefined
                    ? undefined
                    : `${status.gpu.temperatureC} °C`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </div>
          )}
          <div className='quota-row'>
            <div className='quota-row-copy'>
              <strong>Requests</strong>
              <b>{status.running} running · {status.queued} queued</b>
            </div>
            <small className='quota-row-note'>
              {[
                `${status.requests} served`,
                status.decodeTokensPerSecond === undefined
                  ? undefined
                  : `last ${Math.round(status.decodeTokensPerSecond)} tok/s`,
                status.lastRequestAt === undefined
                  ? undefined
                  : `at ${formatNow(status.lastRequestAt)}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          </div>
          {others.length > 0 && (
            <p className='quota-basalt-models'>
              {others.map((model) => `${model.id} (${basaltModelLabel(model.status)})`).join(', ')}
            </p>
          )}
        </>
      )}
      <nav aria-label='Basalt details' className='quota-basalt-links'>
        {readDetails && basaltDetailLinks.map((link) => (
          <button
            key={link.tab}
            onClick={() => setDialogTab(link.tab)}
            type='button'
          >
            {link.label}
          </button>
        ))}
        <a href={provider.statusUrl} rel='noopener' target='_blank'>Status page</a>
      </nav>
      {dialogTab && readDetails && (
        <BasaltDetailsDialog
          initialTab={dialogTab}
          onClose={() => setDialogTab(null)}
          read={readDetails}
          statusUrl={provider.statusUrl}
        />
      )}
    </QuotaReading>
  )
}

const basaltDetailLinks: { tab: BasaltDetailsTab; label: string }[] = [
  { tab: 'requests', label: 'Requests' },
  { tab: 'performance', label: 'Performance' },
  { tab: 'hardware', label: 'Hardware' },
  { tab: 'log', label: 'Log' },
]

function basaltStateLabel(status: BasaltServerStatus): string {
  if (status.state === 'loading') {
    return status.loadPercent === undefined
      ? 'Loading'
      : `Loading ${formatPercent(status.loadPercent)}`
  }
  if (status.state === 'ready') return 'Ready'
  if (status.state === 'asleep') return 'Asleep'
  return 'Unloaded'
}

function basaltStateClass(state: BasaltServerStatus['state']): string | undefined {
  if (state === 'ready') return 'quota-value-on-track'
  if (state === 'loading') return 'quota-value-caution'
  return undefined
}

function basaltModelLabel(status: BasaltServerStatus['models'][number]['status']): string {
  return status === 'unknown' ? 'status unknown' : status
}

function formatGib(mib: number): string {
  return new Intl.NumberFormat(navigator.language, { maximumFractionDigits: 1 })
    .format(mib / 1024)
}

export function Icon() {
  return (
    <svg aria-hidden='true' fill='currentColor' height='13' viewBox='0 0 24 24' width='13'>
      <path d='M4 4h16v6H4zm2 2v2h2V6zM4 14h16v6H4zm2 2v2h2v-2z' />
    </svg>
  )
}
