import { memo } from 'react'
import {
  basaltSamplingDefaultsLabel,
  basaltSamplingPresets,
} from '../../../../shared/basalt-sampling.ts'
import type { BasaltSamplingDefaults, JsonObject } from '../../../../shared/types.ts'
import { ComposerSelect } from './ComposerSelect.tsx'

/**
 * Selector options. `Default` means the model's own settings; when the Basalt server's defaults
 * for the session's loaded model are known they are shown the way the presets show theirs.
 */
function samplingOptions(serverDefaults: BasaltSamplingDefaults | undefined) {
  return [
    {
      label: 'Default',
      value: 'default',
      description: basaltSamplingDefaultsLabel(serverDefaults) ?? 'The model\'s own settings',
    },
    ...basaltSamplingPresets.map((preset) => ({
      label: preset.label,
      value: preset.id,
      description: `temp ${preset.temperature} · top_p ${preset.top_p} · top_k ${preset.top_k}`,
    })),
  ]
}

/** Selects the session's Basalt sampling preset, applied by the Basalt extension. */
export const BasaltSamplingSelect = memo(function BasaltSamplingSelect(
  {
    preset,
    serverDefaults,
    onCommand,
    onError,
  }: {
    preset: string
    /** Sampling the Basalt server applies for the session's model when a request sets none. */
    serverDefaults?: BasaltSamplingDefaults
    onCommand: (command: JsonObject) => Promise<JsonObject>
    onError: (cause: unknown) => void
  },
) {
  return (
    <ComposerSelect
      ariaLabel='Sampling preset'
      onValueChange={(value) =>
        void onCommand({ type: 'prompt', message: `/basalt sampling ${value}` }).catch(onError)}
      options={samplingOptions(serverDefaults)}
      tone='response'
      triggerLabel='Sampling'
      value={preset}
    />
  )
})
