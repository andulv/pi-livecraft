import type { ExtensionContext } from '@earendil-works/pi-coding-agent'
import { isObject } from '../../shared/is-object.ts'
import type { BasaltSamplingDefaults, BasaltServerStatus } from '../../shared/types.ts'

/** Provider ID under which Basalt models, credentials, and quota cards appear. */
export const BASALT_PROVIDER_ID = 'basalt'
export const DEFAULT_BASALT_SERVER_URL = 'http://127.0.0.1:8080'

/** Server root (without `/v1`) and the optional API key Basalt checks as a bearer token. */
export interface BasaltConnection {
  serverUrl: string
  apiKey?: string
  /** Page opened from the quota card; defaults to the server root, Basalt's built-in console. */
  statusUrl: string
}

/** One row of Basalt's `GET /v1/models`, which lists every configured model, loaded or not. */
export interface BasaltModelEntry {
  id: string
  status: 'loading' | 'loaded' | 'unloaded' | 'failed' | 'unknown'
  error?: string
  asleep: boolean
  contextWindow?: number
  input: ('text' | 'image')[]
}

/** Trims the URL and drops trailing slashes and a `/v1` suffix so every caller shares one root. */
export function normalizeServerUrl(value: string): string {
  return value.trim().replace(/\/+$/, '').replace(/\/v1$/, '')
}

export function inferenceUrl(serverUrl: string): string {
  return `${serverUrl}/v1`
}

/** Reads the provider's resolved auth: a `/login basalt` credential or `BASALT_*` variables. */
export async function connectionFromContext(
  ctx: ExtensionContext,
): Promise<BasaltConnection | undefined> {
  const auth = await ctx.modelRegistry.getProviderAuth(BASALT_PROVIDER_ID).catch(() => undefined)
  const serverUrl = auth?.env?.BASALT_BASE_URL
  if (!serverUrl) return undefined
  return connection(serverUrl, auth.auth.apiKey, auth.env?.BASALT_STATUS_URL)
}

export function connection(
  serverUrl: string,
  apiKey: string | undefined,
  statusUrl: string | undefined,
): BasaltConnection {
  const root = normalizeServerUrl(serverUrl)
  return {
    serverUrl: root,
    ...(apiKey ? { apiKey } : {}),
    statusUrl: statusUrl?.trim() || `${root}/`,
  }
}

export class BasaltRequestError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/**
 * Calls one Basalt endpoint and returns its JSON body. Basalt reports failures as
 * `{"error": {"message"}}`; a fronting proxy may answer in plain text instead.
 */
export async function basaltRequest(
  server: BasaltConnection,
  path: string,
  options: {
    method?: 'GET' | 'POST'
    body?: unknown
    headers?: Record<string, string>
    signal?: AbortSignal
    timeoutMs?: number
  } = {},
): Promise<unknown> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 15_000)
  const response = await fetch(`${server.serverUrl}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      Accept: 'application/json',
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(server.apiKey ? { Authorization: `Bearer ${server.apiKey}` } : {}),
      ...options.headers,
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
  })
  const text = await response.text()
  let body: unknown
  try {
    body = text ? JSON.parse(text) : undefined
  } catch {
    body = undefined
  }
  if (!response.ok) {
    const error = isObject(body) && isObject(body.error) ? body.error.message : undefined
    const status = isObject(body) && typeof body.status === 'string' ? body.status : undefined
    throw new BasaltRequestError(
      response.status,
      typeof error === 'string' && error
        ? error
        : status ?? `HTTP ${response.status}${text && text.length < 120 ? `: ${text.trim()}` : ''}`,
    )
  }
  return body
}

export async function listModels(
  server: BasaltConnection,
  signal?: AbortSignal,
): Promise<BasaltModelEntry[]> {
  return parseModelList(await basaltRequest(server, '/v1/models', { signal }))
}

/** Normalizes `GET /v1/status`; undefined when the body is not a Basalt status. */
export function parseServerStatus(value: unknown): BasaltServerStatus | undefined {
  if (!isObject(value) || value.service !== 'basalt') return undefined
  const load = isObject(value.load) ? value.load : undefined
  const swap = isObject(value.swap) ? value.swap : undefined
  const activity = isObject(value.activity) ? value.activity : {}
  const concurrency = isObject(value.concurrency) ? value.concurrency : {}
  const timings = isObject(value.last_timings) ? value.last_timings : {}
  const gpu = isObject(value.machine) && isObject(value.machine.gpu) ? value.machine.gpu : undefined
  const lastRequestAt = count(activity.last_request_at)
  const loadPercent = finite(load?.percent)
  return {
    state: value.asleep === true
      ? 'asleep'
      : value.loading === true || typeof swap?.to === 'string'
      ? 'loading'
      : value.loaded === true
      ? 'ready'
      : 'unloaded',
    ...(typeof value.model === 'string' && value.model ? { model: value.model } : {}),
    ...(loadPercent === undefined ? {} : { loadPercent }),
    ...(typeof swap?.to === 'string'
      ? {
        swap: {
          ...(typeof swap.from === 'string' ? { from: swap.from } : {}),
          to: swap.to,
          waiting: count(swap.waiting) ?? 0,
        },
      }
      : {}),
    running: count(concurrency.running) ?? count(activity.in_flight) ?? 0,
    queued: count(concurrency.queued) ?? 0,
    requests: count(activity.requests) ?? 0,
    // Basalt reports Unix seconds.
    ...(lastRequestAt ? { lastRequestAt: lastRequestAt * 1000 } : {}),
    ...optional('decodeTokensPerSecond', finite(timings.predicted_per_second)),
    ...optional('promptTokensPerSecond', finite(timings.prompt_per_second)),
    ...optional('uptimeSeconds', count(value.uptime_s)),
    ...(gpu && typeof gpu.name === 'string' && finite(gpu.total_mib)
      ? {
        gpu: {
          name: gpu.name,
          usedMib: finite(gpu.used_mib) ?? 0,
          totalMib: finite(gpu.total_mib) ?? 0,
          ...optional('utilPercent', finite(gpu.util_pct)),
          ...optional('temperatureC', finite(gpu.temp_c)),
        },
      }
      : {}),
    models: parseModelList(value.models).map(({ id, status, asleep }) => ({ id, status, asleep })),
  }
}

/**
 * The sampling defaults in a `GET /props` body (llama.cpp's `default_generation_settings.params`).
 * Basalt reads them from the model and server configuration and refuses the read while the model
 * loads, so callers keep the last known values.
 */
export function parseSamplingDefaults(value: unknown): BasaltSamplingDefaults | undefined {
  const settings = isObject(value) && isObject(value.default_generation_settings)
    ? value.default_generation_settings
    : undefined
  const params = settings && isObject(settings.params) ? settings.params : undefined
  if (!params) return undefined
  const defaults: BasaltSamplingDefaults = {
    ...optional('temperature', finite(params.temperature)),
    ...optional('top_p', finite(params.top_p)),
    ...optional('top_k', finite(params.top_k)),
    ...optional('min_p', finite(params.min_p)),
  }
  return Object.keys(defaults).length ? defaults : undefined
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function count(value: unknown): number | undefined {
  const number = finite(value)
  return number === undefined ? undefined : Math.max(0, number)
}

function optional<K extends string>(key: K, value: number | undefined): { [P in K]?: number } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: number }
}

/** Parses `GET /v1/models` (or the `models` field of `/v1/status`); malformed rows are skipped. */
export function parseModelList(value: unknown): BasaltModelEntry[] {
  const rows = isObject(value) && Array.isArray(value.data)
    ? value.data
    : isObject(value) && Array.isArray(value.models)
    ? value.models
    : Array.isArray(value)
    ? value
    : []
  return rows.flatMap((row): BasaltModelEntry[] => {
    if (!isObject(row) || typeof row.id !== 'string' || !row.id) return []
    const status = isObject(row.status) ? row.status : undefined
    const value = status?.value
    const contextWindow = isObject(row.meta) ? row.meta.n_ctx : undefined
    const modalities = isObject(row.architecture) ? row.architecture.input_modalities : undefined
    return [{
      id: row.id,
      status: value === 'loading' || value === 'loaded' || value === 'unloaded'
          || value === 'failed'
        ? value
        : 'unknown',
      ...(typeof status?.error === 'string' ? { error: status.error } : {}),
      asleep: row.asleep === true,
      ...(typeof contextWindow === 'number' && contextWindow > 0 ? { contextWindow } : {}),
      input: Array.isArray(modalities) && modalities.includes('image')
        ? ['text', 'image']
        : ['text'],
    }]
  })
}
