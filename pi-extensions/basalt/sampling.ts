import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import {
  basaltSamplingPreset,
  basaltSamplingPresets,
  basaltSamplingProtocol,
  latestBasaltSampling,
  supportsBasaltSampling,
} from '../../shared/basalt-sampling.ts'
import { isObject } from '../../shared/is-object.ts'
import type { BasaltSamplingPresetId } from '../../shared/types.ts'

const statusKey = 'basalt-sampling'

/**
 * Per-session sampling presets for Basalt models, the way thinking levels work: the choice is a
 * session entry on the active branch, so it survives reopening and follows tree navigation, and
 * it overrides temperature, top_p, and top_k (including `models.json` `samplingParams`) on every
 * Basalt request. Without a preset, requests keep the model's own settings.
 */
export function registerBasaltSampling(pi: ExtensionAPI): {
  /** Applies `preset` (or `default`); returns an error message for an unknown name. */
  select(argument: string, ctx: ExtensionContext): string | undefined
} {
  let preset: BasaltSamplingPresetId | undefined

  function showStatus(ctx: ExtensionContext): void {
    const selected = basaltSamplingPreset(preset)
    ctx.ui.setStatus(
      statusKey,
      selected && supportsBasaltSampling(ctx.model) ? `sampling: ${selected.label}` : undefined,
    )
  }

  function restore(ctx: ExtensionContext): void {
    preset = latestBasaltSampling(ctx.sessionManager.getEntries(), ctx.sessionManager.getLeafId())
    showStatus(ctx)
  }

  pi.on('session_start', (_event, ctx) => restore(ctx))
  pi.on('session_tree', (_event, ctx) => restore(ctx))
  pi.on('model_select', (_event, ctx) => showStatus(ctx))

  pi.on('before_provider_request', (event, ctx) => {
    const selected = basaltSamplingPreset(preset)
    if (!selected || !supportsBasaltSampling(ctx.model) || !isObject(event.payload))
      return undefined
    return {
      ...event.payload,
      temperature: selected.temperature,
      top_p: selected.top_p,
      top_k: selected.top_k,
    }
  })

  return {
    select(argument, ctx) {
      const name = argument.trim().toLowerCase()
      const next = basaltSamplingPresets.find((candidate) => candidate.id === name)?.id
      if (!next && name !== 'default') {
        return `Unknown sampling preset "${argument}". Use default or ${
          basaltSamplingPresets.map((candidate) => candidate.id).join(', ')
        }.`
      }
      preset = next
      pi.appendEntry(basaltSamplingProtocol, next ? { preset: next } : {})
      showStatus(ctx)
      return undefined
    },
  }
}
