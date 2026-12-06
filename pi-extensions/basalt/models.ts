import { BASALT_PROVIDER_ID, type BasaltModelEntry, inferenceUrl } from './client.ts'

type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
type ThinkingLevelMap = Record<ThinkingLevel, string | null>

/**
 * Effort values per model family, sent as `reasoning_effort`. Basalt does not report
 * them through its API; they follow the per-model table in Basalt's `docs/models/index.md`.
 * Levels a family folds into another are hidden so every offered level differs. Basalt
 * itself reads `xhigh` as `max`, so only one of the two is ever offered.
 */
const families: { pattern: RegExp; levels: Partial<ThinkingLevelMap> }[] = [
  // Qwen4: medium equals high, and Basalt's `max` is the model's own xhigh.
  { pattern: /qwen-?4/i, levels: { off: 'none', low: 'low', high: 'high', xhigh: 'max' } },
  // DeepSeek V4.1 Flash: low is 50, medium and high are 75, max is 100.
  { pattern: /deepseek/i, levels: { off: 'none', low: 'low', high: 'high', max: 'max' } },
  // Hy4 Flash: everything between none and max is high.
  { pattern: /hy-?4|hunyuan/i, levels: { off: 'none', high: 'high', max: 'max' } },
  {
    pattern: /inkling/i,
    levels: {
      off: 'none',
      minimal: 'minimal',
      low: 'low',
      medium: 'medium',
      high: 'high',
      max: 'max',
    },
  },
  // Gemma 4: thinking is on or off.
  { pattern: /gemma/i, levels: { off: 'none', high: 'high' } },
]

/** Qwen3.8 Flash-Next and the families documented "as Flash-Next": high already is max. */
const defaultLevels: Partial<ThinkingLevelMap> = {
  off: 'none',
  low: 'low',
  medium: 'medium',
  high: 'high',
}

/** Every level is listed explicitly: Pi falls back to defaults for omitted off through high. */
export function thinkingLevelMap(modelId: string): ThinkingLevelMap {
  const levels = families.find((family) => family.pattern.test(modelId))?.levels ?? defaultLevels
  return {
    off: null,
    minimal: null,
    low: null,
    medium: null,
    high: null,
    xhigh: null,
    max: null,
    ...levels,
  }
}

/** Failed models cannot serve; loading, unloaded, and asleep ones load or wake on request. */
export function isSelectable(model: BasaltModelEntry): boolean {
  return model.status !== 'failed'
}

/** A Pi chat model for one Basalt row, served through Basalt's OpenAI-compatible endpoint. */
export function toPiModel(model: BasaltModelEntry, serverUrl: string) {
  const contextWindow = model.contextWindow ?? 131_072
  return {
    id: model.id,
    name: model.id,
    api: 'openai-completions' as const,
    provider: BASALT_PROVIDER_ID,
    baseUrl: inferenceUrl(serverUrl),
    reasoning: true,
    thinkingLevelMap: thinkingLevelMap(model.id),
    input: model.input,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
    maxTokens: contextWindow,
    compat: {
      thinkingFormat: 'openai' as const,
      supportsReasoningEffort: true,
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsUsageInStreaming: true,
      supportsStrictMode: false,
      maxTokensField: 'max_tokens' as const,
      // Basalt keys its conversation cache and `/v1/answer_now` on `x-session-affinity`.
      sendSessionAffinityHeaders: true,
      sessionAffinityFormat: 'openai-nosession' as const,
    },
  }
}
