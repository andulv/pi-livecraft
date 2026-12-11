import type { JsonObject } from '../../../shared/types.ts'

/** Mapping needs judgement about what the boxes are; suggest a strong model, which the reader can change. */
export const atlasMappingModelSuggestion = 'anthropic/claude-opus-5-5'

export interface AtlasModelChoice {
  provider: string
  modelId: string
}

/** `provider/model`; the model id may itself contain slashes (for example OpenRouter ids). */
export function parseAtlasModelChoice(value: string): AtlasModelChoice | undefined {
  const text = value.trim()
  const slash = text.indexOf('/')
  if (slash <= 0 || slash === text.length - 1) return undefined
  return { provider: text.slice(0, slash), modelId: text.slice(slash + 1) }
}

export function modelKeys(models: readonly JsonObject[]): string[] {
  return models.flatMap((model) =>
    typeof model.provider === 'string' && typeof model.id === 'string'
      ? [`${model.provider}/${model.id}`]
      : []
  )
}
