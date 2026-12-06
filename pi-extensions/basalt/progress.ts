import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import { ACTIVITY_DETAIL_STATUS_KEY } from '../../shared/extension-status.ts'
import { isObject } from '../../shared/is-object.ts'
import type { BasaltServerStatus } from '../../shared/types.ts'
import {
  BASALT_PROVIDER_ID,
  basaltRequest,
  connectionFromContext,
  parseServerStatus,
} from './client.ts'

/** Basalt's `prompt_progress`: `processed` includes the `cache` prefix it reused. */
export interface PromptProgress {
  total: number
  cache: number
  processed: number
}

/** A request shorter than this never shows progress, so quick replies do not flicker. */
const pollDelayMs = 1500
const pollIntervalMs = 1000

/**
 * Shows what Basalt does before a reply starts: waiting for a model swap or its turn, loading
 * weights, and reading the prompt. The stream carries only prompt progress (requested with
 * `return_progress`); model loads and queues send keep-alives, so those come from polling
 * `/v1/status` until the first progress or reply chunk arrives.
 */
export function registerBasaltProgress(pi: ExtensionAPI): void {
  let request:
    | { id: number; model: string; ctx: ExtensionContext; timer?: NodeJS.Timeout }
    | undefined
  let nextId = 0

  function show(ctx: ExtensionContext, text: string | undefined): void {
    ctx.ui.setStatus(ACTIVITY_DETAIL_STATUS_KEY, text)
    ctx.ui.setWorkingMessage(text)
  }

  function finish(): void {
    if (!request) return
    clearTimeout(request.timer)
    show(request.ctx, undefined)
    request = undefined
  }

  async function poll(id: number): Promise<void> {
    const current = request
    if (current?.id !== id) return
    const server = await connectionFromContext(current.ctx)
    const status = server
      ? parseServerStatus(await basaltRequest(server, '/v1/status').catch(() => undefined))
      : undefined
    // The reply may have started, or another request replaced this one, while the poll ran.
    if (request?.id !== id) return
    const text = status && waitingText(status, current.model)
    if (text) show(current.ctx, text)
    current.timer = setTimeout(() => void poll(id), pollIntervalMs)
  }

  pi.on('before_provider_request', (event, ctx) => {
    finish()
    const payload = event.payload
    if (
      ctx.model?.provider !== BASALT_PROVIDER_ID || !isObject(payload) || payload.stream !== true
      || typeof payload.model !== 'string'
    ) return undefined
    const id = ++nextId
    request = { id, model: payload.model, ctx }
    request.timer = setTimeout(() => void poll(id), pollDelayMs)
    return { ...payload, return_progress: true }
  })

  pi.on('provider_stream_event', (event) => {
    if (!request || event.provider !== BASALT_PROVIDER_ID) return
    const progress = promptProgress(event.data)
    if (progress) {
      clearTimeout(request.timer)
      show(request.ctx, readingText(progress))
    } else if (startsReply(event.data)) {
      finish()
    }
  })

  pi.on('after_provider_response', (event) => {
    if (event.status >= 400) finish()
  })
  pi.on('turn_end', () => finish())
  pi.on('agent_end', () => finish())
  pi.on('session_shutdown', () => finish())
}

/** The `prompt_progress` of a streamed chunk, if it carries one. */
export function promptProgress(data: unknown): PromptProgress | undefined {
  const progress = isObject(data) && isObject(data.prompt_progress)
    ? data.prompt_progress
    : undefined
  if (
    !progress || typeof progress.total !== 'number' || typeof progress.processed !== 'number'
    || progress.total <= 0
  ) return undefined
  return {
    total: progress.total,
    cache: typeof progress.cache === 'number' ? progress.cache : 0,
    processed: progress.processed,
  }
}

/** Whether a streamed chunk carries reply text, reasoning, or a tool call. */
export function startsReply(data: unknown): boolean {
  const choices = isObject(data) && Array.isArray(data.choices) ? data.choices : []
  return choices.some((choice) => {
    const delta = isObject(choice) && isObject(choice.delta) ? choice.delta : undefined
    return Boolean(
      delta && (delta.content || delta.reasoning_content
        || (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0)),
    )
  })
}

export function readingText(progress: PromptProgress): string {
  if (progress.processed >= progress.total) return 'Basalt: prompt read, starting the reply'
  const percent = Math.floor((progress.processed / progress.total) * 100)
  const cached = progress.cache > 0 ? `, ${compact(progress.cache)} cached` : ''
  return `Basalt: reading prompt ${percent}% (${compact(progress.processed)}/${
    compact(progress.total)
  }${cached})`
}

/** What keeps `model`'s request from starting, or undefined when Basalt reports nothing. */
export function waitingText(status: BasaltServerStatus, model: string): string | undefined {
  const percent = status.loadPercent === undefined ? '' : ` ${Math.round(status.loadPercent)}%`
  if (status.swap) {
    return status.swap.to === model
      ? `Basalt: loading ${model}${percent}${
        status.swap.from ? ` (unloading ${status.swap.from})` : ''
      }`
      : `Basalt: waiting for ${status.swap.to} to load`
  }
  if (status.state === 'loading') return `Basalt: loading ${status.model ?? model}${percent}`
  if (status.state === 'asleep') return 'Basalt: waking the server'
  if (status.queued > 0) {
    return `Basalt: queued (${status.queued} waiting, ${status.running} running)`
  }
  return undefined
}

function compact(tokens: number): string {
  // Rounded down, so an unfinished read never shows its total.
  if (tokens >= 10_000) return `${Math.floor(tokens / 1000)}k`
  return tokens >= 1000 ? `${Math.floor(tokens / 100) / 10}k` : `${tokens}`
}
