import { memo } from 'react'
import { basaltSamplingPresets } from '../../../../shared/basalt-sampling.ts'
import type { JsonObject } from '../../../../shared/types.ts'
import { ComposerSelect } from './ComposerSelect.tsx'

const samplingOptions = [
  { label: 'Default', value: 'default', description: 'The model\'s own settings' },
  ...basaltSamplingPresets.map((preset) => ({
    label: preset.label,
    value: preset.id,
    description: `temp ${preset.temperature} · top_p ${preset.top_p} · top_k ${preset.top_k}`,
  })),
]

/** Selects the session's Basalt sampling preset, applied by the Basalt extension. */
export const BasaltSamplingSelect = memo(function BasaltSamplingSelect(
  { preset, onCommand, onError }: {
    preset: string
    onCommand: (command: JsonObject) => Promise<JsonObject>
    onError: (cause: unknown) => void
  },
) {
  return (
    <ComposerSelect
      ariaLabel='Sampling preset'
      onValueChange={(value) =>
        void onCommand({ type: 'prompt', message: `/basalt sampling ${value}` }).catch(onError)}
      options={samplingOptions}
      tone='response'
      triggerLabel='Sampling'
      value={preset}
    />
  )
})
