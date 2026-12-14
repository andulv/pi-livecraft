import { isObject } from './is-object.ts'
import type {
  BasaltSamplingDefaults,
  BasaltServerModel,
  BasaltServerStatus,
  JsonObject,
} from './types.ts'

/** Validates a Basalt status the extension already normalized; undefined when malformed. */
export function parseBasaltServerStatus(value: unknown): BasaltServerStatus | undefined {
  const status = object(value)
  if (
    !status || !basaltStates.has(status.state as BasaltServerStatus['state'])
    || !finiteNumber(status.running) || !finiteNumber(status.queued)
    || !finiteNumber(status.requests) || !Array.isArray(status.models)
  ) return undefined
  const models = status.models.map(parseBasaltModel)
  if (models.some((model) => model === undefined)) return undefined
  const swap = object(status.swap)
  const gpu = object(status.gpu)
  return {
    state: status.state as BasaltServerStatus['state'],
    ...(typeof status.model === 'string' ? { model: status.model.slice(0, 160) } : {}),
    ...optionalNumber('loadPercent', status.loadPercent),
    ...(swap && typeof swap.to === 'string' && finiteNumber(swap.waiting)
      ? {
        swap: {
          ...(typeof swap.from === 'string' ? { from: swap.from.slice(0, 160) } : {}),
          to: swap.to.slice(0, 160),
          waiting: Math.max(0, swap.waiting),
        },
      }
      : {}),
    running: Math.max(0, status.running),
    queued: Math.max(0, status.queued),
    requests: Math.max(0, status.requests),
    ...optionalNumber('lastRequestAt', status.lastRequestAt),
    ...optionalNumber('decodeTokensPerSecond', status.decodeTokensPerSecond),
    ...optionalNumber('promptTokensPerSecond', status.promptTokensPerSecond),
    ...optionalNumber('uptimeSeconds', status.uptimeSeconds),
    ...(gpu && typeof gpu.name === 'string' && finiteNumber(gpu.usedMib)
        && finiteNumber(gpu.totalMib)
      ? {
        gpu: {
          name: gpu.name.slice(0, 80),
          usedMib: gpu.usedMib,
          totalMib: gpu.totalMib,
          ...optionalNumber('utilPercent', gpu.utilPercent),
          ...optionalNumber('temperatureC', gpu.temperatureC),
        },
      }
      : {}),
    ...parseSamplingDefaultsByModel(status.samplingDefaultsByModel),
    models: models as BasaltServerModel[],
  }
}

const basaltStates = new Set<BasaltServerStatus['state']>([
  'ready',
  'loading',
  'asleep',
  'unloaded',
])
const basaltModelStates = new Set<BasaltServerModel['status']>([
  'loading',
  'loaded',
  'unloaded',
  'failed',
  'unknown',
])

/** Validates the per-model sampling defaults map; entries without usable parameters are dropped. */
function parseSamplingDefaultsByModel(
  value: unknown,
): Pick<BasaltServerStatus, 'samplingDefaultsByModel'> {
  const map = object(value)
  if (!map) return {}
  const samplingDefaultsByModel: Record<string, BasaltSamplingDefaults> = {}
  for (const [id, raw] of Object.entries(map)) {
    const defaults = parseSamplingDefaults(raw)
    if (id && defaults) samplingDefaultsByModel[id.slice(0, 160)] = defaults
  }
  return Object.keys(samplingDefaultsByModel).length ? { samplingDefaultsByModel } : {}
}

function parseSamplingDefaults(value: unknown): BasaltSamplingDefaults | undefined {
  const defaults = object(value)
  if (!defaults) return undefined
  const samplingDefaults = {
    ...optionalNumber('temperature', defaults.temperature),
    ...optionalNumber('top_p', defaults.top_p),
    ...optionalNumber('top_k', defaults.top_k),
    ...optionalNumber('min_p', defaults.min_p),
  }
  return Object.keys(samplingDefaults).length ? samplingDefaults : undefined
}

function parseBasaltModel(value: unknown): BasaltServerModel | undefined {
  const model = object(value)
  if (
    !model || typeof model.id !== 'string' || !model.id
    || !basaltModelStates.has(model.status as BasaltServerModel['status'])
  ) return undefined
  return {
    id: model.id.slice(0, 160),
    status: model.status as BasaltServerModel['status'],
    asleep: model.asleep === true,
  }
}

function optionalNumber<K extends string>(key: K, value: unknown): { [P in K]?: number } {
  return (finiteNumber(value) ? { [key]: value } : {}) as { [P in K]?: number }
}

function object(value: unknown): JsonObject | undefined {
  return isObject(value) ? value : undefined
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}
