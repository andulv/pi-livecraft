import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

const provider = 'github-copilot'

/** Adds allowlisted HTTP 429 details to Pi's existing provider error message. */
export default function registerCopilotRateLimits(pi: ExtensionAPI): void {
  let pending: { model: string; hint: string } | undefined
  pi.on('before_provider_request', () => {
    pending = undefined
  })
  pi.on('after_provider_response', ({ status, headers }, { model }) => {
    // Pi can receive several responses for one model request. Only the last counts.
    pending = undefined
    if (status !== 429 || model?.provider !== provider) return
    const hint = formatRateLimitHint(headers, Date.now())
    if (hint) pending = { model: model.id, hint }
  })
  pi.on('message_end', ({ message }) => {
    if (message.role !== 'assistant') return
    const limit = pending
    pending = undefined
    if (
      !limit || message.provider !== provider || message.model !== limit.model
      || message.stopReason !== 'error' || !message.errorMessage || !/\b429\b/
        .test(message.errorMessage)
    ) return
    return { message: { ...message, errorMessage: `${message.errorMessage} · ${limit.hint}` } }
  })
}

function formatRateLimitHint(headers: Readonly<Record<string, string>>, now: number): string {
  const retryMs = decimal(headers['retry-after-ms'])
  const retryAfter = headers['retry-after']?.trim() ?? ''
  const retrySeconds = decimal(retryAfter)
  const retryAt = futureTime(
    retryMs !== undefined
      ? now + retryMs
      : retrySeconds !== undefined
      ? now + retrySeconds * 1000
      : Date.parse(retryAfter),
    now,
  )
  const session = formatWindow('Session', headers['x-usage-ratelimit-session'], now)
  const weekly = formatWindow('Weekly', headers['x-usage-ratelimit-weekly'], now)
  return [retryAt && `Retry after ${retryAt}`, session, weekly].filter(Boolean).join(' · ')
}

function formatWindow(label: string, header: string | undefined, now: number): string | undefined {
  if (!header) return
  const fields = new URLSearchParams(header)
  if (fields.get('ent') === '-1') return // Copilot's sentinel for an unlimited window.
  const remaining = decimal(fields.get('rem'))
  const percent = remaining !== undefined && remaining <= 100 ? `${remaining}% left` : undefined
  const reset = futureTime(Date.parse(fields.get('rst') ?? ''), now)
  const details = [percent, reset && `resets ${reset}`].filter(Boolean).join(', ')
  return details ? `${label}: ${details}` : undefined
}

function decimal(value: string | null | undefined): number | undefined {
  if (value == null || !/^\d+(?:\.\d+)?$/.test(value.trim())) return
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

function futureTime(timestamp: number, now: number): string | undefined {
  if (timestamp <= now) return
  const date = new Date(Math.ceil(timestamp / 1000) * 1000)
  if (!Number.isFinite(date.getTime())) return
  return date.toISOString().replace('T', ' ').replace(/(:00)?\.000Z$/, ' UTC')
}
