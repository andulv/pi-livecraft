import { latestBranchCustomData } from './branch-entries.ts'
import { isObject } from './is-object.ts'
import type {
  BasaltSamplingDefaults,
  BasaltSamplingPresetId,
  BasaltSamplingReport,
} from './types.ts'

/**
 * Identity shared by the Basalt extension and Livecraft: the session entry type that records the
 * session's sampling preset. The extension applies the preset to Basalt requests; Livecraft reads
 * the entry from the session history for the composer's selector.
 */
export const basaltSamplingProtocol = 'pi-livecraft.basalt-sampling'

export interface BasaltSamplingPreset {
  id: BasaltSamplingPresetId
  label: string
  temperature: number
  top_p: number
  top_k: number
}

/**
 * Presets measured on the MAF discovery task (5 repetitions each, all 5/5). Focused was the
 * earlier `models.json` default. Creative's top_k was lowered from 80 to 64.
 */
export const basaltSamplingPresets: readonly BasaltSamplingPreset[] = [
  { id: 'deterministic', label: 'Deterministic', temperature: 0.1, top_p: 0.7, top_k: 10 },
  { id: 'focused', label: 'Focused', temperature: 0.3, top_p: 0.9, top_k: 20 },
  { id: 'balanced', label: 'Balanced', temperature: 0.5, top_p: 0.95, top_k: 40 },
  { id: 'creative', label: 'Creative', temperature: 0.7, top_p: 0.98, top_k: 64 },
]

export function basaltSamplingPreset(
  id: unknown,
): BasaltSamplingPreset | undefined {
  return basaltSamplingPresets.find((preset) => preset.id === id)
}

/**
 * Preset-style parameter line for the server's sampling defaults, e.g. `temp 1 · top_p 0.95 ·
 * top_k 20`; undefined unless all three fields a preset overrides are known.
 */
export function basaltSamplingDefaultsLabel(
  defaults: BasaltSamplingDefaults | undefined,
): string | undefined {
  if (
    !defaults || defaults.temperature === undefined || defaults.top_p === undefined
    || defaults.top_k === undefined
  ) return undefined
  return `temp ${defaults.temperature} · top_p ${defaults.top_p} · top_k ${defaults.top_k}`
}

/** Preset id of untrusted entry data `{ preset }`; undefined means the model's own defaults. */
export function parseBasaltSampling(value: unknown): BasaltSamplingPresetId | undefined {
  const preset = isObject(value) ? value.preset : undefined
  return basaltSamplingPresets.find((candidate) => candidate.id === preset)?.id
}

/** The preset recorded on the active branch, or undefined for the model's own defaults. */
export function latestBasaltSampling(
  entries: readonly unknown[],
  leafId: unknown,
): BasaltSamplingPresetId | undefined {
  const latest = latestBranchCustomData(entries, leafId, basaltSamplingProtocol)
  return latest ? parseBasaltSampling(latest.data) : undefined
}

/** Presets apply only to models served by the Basalt provider. */
export function supportsBasaltSampling(model: unknown): boolean {
  return isObject(model) && model.provider === 'basalt'
}

/** Composer report: supported only for a Basalt model in a session whose Basalt extension loaded. */
export function basaltSamplingReport(
  preset: BasaltSamplingPresetId | undefined,
  model: unknown,
  commands: readonly unknown[],
): BasaltSamplingReport {
  const registered = commands.some((command) => isObject(command) && command.name === 'basalt')
  if (!registered || !supportsBasaltSampling(model)) return { supported: false }
  return preset ? { supported: true, preset } : { supported: true }
}
