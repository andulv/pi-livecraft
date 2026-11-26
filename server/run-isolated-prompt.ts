import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ISOLATED_AGENT_DIR, PiProcess } from './pi-process.ts'
import { assistantText, cheapestAvailableModel } from './prompt-improvement.ts'
import type { JsonObject } from '../shared/types.ts'
import { isObject } from '../shared/is-object.ts'

/**
 * Pi registers providers contributed by built-in extensions — for example the provider whose
 * models a running llama.cpp router publishes — some seconds after the process starts, so
 * `set_model` for such a provider must wait for discovery instead of racing it.
 */
const modelDiscoveryTimeoutMs = 20_000
const modelDiscoveryIntervalMs = 400

/** Lazy-init promise so concurrent isolated prompts share a single directory setup. */
let isolatedDirReady: Promise<void> | undefined

/**
 * Creates the dedicated isolated Pi profile directory and copies auth/models from the
 * user's main config so the isolated process can authenticate and list models without
 * sharing the default-settings write target.
 */
async function ensureIsolatedAgentDir(): Promise<void> {
  if (isolatedDirReady) return isolatedDirReady
  isolatedDirReady = (async () => {
    await mkdir(ISOLATED_AGENT_DIR, { recursive: true })
    const mainDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent')
    for (const file of ['auth.json', 'models.json']) {
      const dest = join(ISOLATED_AGENT_DIR, file)
      try {
        await stat(dest)
      } catch {
        try {
          await copyFile(join(mainDir, file), dest)
        } catch {
          // File may not exist (e.g. no custom models.json) — that's fine.
        }
      }
    }
  })()
  return isolatedDirReady
}

/** Configuration for an isolated, disposable Pi prompt execution. */
export interface RunIsolatedPromptOptions {
  /** Working directory for the Pi process. */
  cwd: string
  /** The prompt text to send (sent as-is to the model). */
  prompt: string
  /** System prompt for the disposable session (defaults to empty). */
  systemPrompt?: string
  /** Thinking level: 'off', 'low', 'medium', or 'high' (defaults to 'off'). */
  thinkingLevel?: string
  /** Model to use. When omitted, the isolated profile's default model is used, falling back to the cheapest available. */
  model?: { provider: string; modelId: string }
  /** Selects the cheapest model whose provider matches this name or one of its hyphenated variants. */
  modelProvider?: string
  /** Extension paths to load. Omit to disable all extensions. */
  extensions?: string[]
  /** Tool names to load. Omit to disable all tools. */
  tools?: string[]
  /** Whether Pi loads AGENTS.md/CLAUDE.md from parent directories (default true). Set false to provide your own context. */
  includeContextFiles?: boolean
}

/** Result of running a prompt in an isolated Pi process. */
export interface IsolatedPromptResult {
  text: string
  /** USD cost of the isolated execution, if Pi exposes it. */
  cost?: number
}

/**
 * Runs a prompt in an isolated, disposable Pi process and returns the
 * assistant's text response with optional cost metadata.
 *
 * The process is terminated immediately after the response is extracted,
 * regardless of success or failure.
 */
export async function runIsolatedPrompt(
  options: RunIsolatedPromptOptions,
): Promise<IsolatedPromptResult> {
  await ensureIsolatedAgentDir()
  const pi = new PiProcess(options.cwd, randomUUID(), undefined, {
    isolated: true,
    systemPrompt: options.systemPrompt,
    thinkingLevel: options.thinkingLevel,
    extensions: options.extensions,
    tools: options.tools,
    includeContextFiles: options.includeContextFiles,
  })

  try {
    const choice = await selectModel(pi, {
      requested: options.model,
      requestedProvider: options.model ? undefined : options.modelProvider,
      profileDefault: options.model || options.modelProvider
        ? undefined
        : await isolatedProfileDefaultModel(),
    })
    await pi.request({
      type: 'set_model',
      provider: choice.provider,
      modelId: choice.modelId,
    })

    const settled = waitForPiEvent(pi, 'agent_settled')
    await Promise.all([
      pi.request({ type: 'prompt', message: options.prompt }),
      settled,
    ])

    const text = assistantText(await pi.request({ type: 'get_messages' }))
    if (!text) throw new Error('The model returned no text')

    let cost: number | undefined
    try {
      const stats = await pi.request({ type: 'get_session_stats' })
      if (isObject(stats.data) && typeof stats.data.cost === 'number') cost = stats.data.cost
    } catch {
      // Stats unavailable on this Pi version; cost stays undefined.
    }

    return { text, cost }
  } finally {
    await pi.terminate()
  }
}

/** Model identity as listed by Pi's `get_available_models`. */
interface AvailableModel {
  provider: string
  modelId: string
}

/** The model chosen for a disposable process, with the rule that selected it. */
export interface IsolatedModelChoice extends AvailableModel {
  /** `requested` = caller-supplied, `profile` = profile default, `cheapest` = provider/global fallback. */
  source: 'requested' | 'profile' | 'cheapest'
}

/** Returns the models Pi has listed so far; empty while extension providers are still discovering. */
export function availableModels(response: JsonObject | undefined): AvailableModel[] {
  if (!response || !isObject(response.data) || !Array.isArray(response.data.models)) return []
  return response
    .data
    .models
    .filter(
      (model): model is JsonObject =>
        isObject(model) && typeof model.id === 'string' && typeof model.provider === 'string',
    )
    .map((model) => ({ provider: String(model.provider), modelId: String(model.id) }))
}

/**
 * Selects the model for a disposable Pi process: the caller's request wins, then the isolated
 * profile's own default model, then the cheapest listed model. Returns `undefined` when a wanted
 * model is not listed yet, which means provider discovery is still in flight.
 */
export function selectIsolatedModel(
  response: JsonObject | undefined,
  wanted: {
    requested?: AvailableModel
    requestedProvider?: string
    profileDefault?: AvailableModel
  },
): IsolatedModelChoice | undefined {
  const target = wanted.requested ?? wanted.profileDefault
  if (target) {
    const listed = availableModels(response)
      .some((model) => model.provider === target.provider && model.modelId === target.modelId)
    return listed ? { ...target, source: wanted.requested ? 'requested' : 'profile' } : undefined
  }

  const listed = isObject(response?.data) && Array.isArray(response.data.models)
    ? response.data.models
    : []
  const requestedProvider = wanted.requestedProvider
  const eligible = requestedProvider
    ? listed.filter((model) =>
      isObject(model) && typeof model.provider === 'string'
      && providerMatches(model.provider, requestedProvider)
    )
    : listed
  const choice = cheapestAvailableModel({ data: { models: eligible } })
  return choice
    ? { provider: choice.provider, modelId: choice.id, source: 'cheapest' }
    : undefined
}

function providerMatches(candidate: string, requested: string): boolean {
  return candidate === requested || candidate.startsWith(`${requested}-`)
}

/** Reads the isolated profile's default model so auxiliary work uses what the user configured for it. */
async function isolatedProfileDefaultModel(): Promise<AvailableModel | undefined> {
  try {
    const settings: unknown = JSON.parse(
      await readFile(join(ISOLATED_AGENT_DIR, 'settings.json'), 'utf8'),
    )
    if (
      !isObject(settings)
      || typeof settings.defaultModel !== 'string'
      || typeof settings.defaultProvider !== 'string'
    ) {
      return undefined
    }

    return { provider: settings.defaultProvider, modelId: settings.defaultModel }
  } catch {
    return undefined
  }
}

/**
 * Waits out provider discovery, then resolves the model to set. A caller-supplied model must be
 * listed or the prompt fails; a missing profile default degrades to the cheapest listed model.
 */
async function selectModel(
  pi: PiProcess,
  wanted: {
    requested?: AvailableModel
    requestedProvider?: string
    profileDefault?: AvailableModel
  },
): Promise<IsolatedModelChoice> {
  const deadline = Date.now() + modelDiscoveryTimeoutMs
  let response: JsonObject | undefined
  for (;;) {
    response = await pi.request({ type: 'get_available_models' })
    const choice = selectIsolatedModel(response, wanted)
    if (choice) return choice
    if (Date.now() >= deadline) break
    await new Promise((resolve) => setTimeout(resolve, modelDiscoveryIntervalMs))
  }

  if (!wanted.requested && !wanted.requestedProvider) {
    const fallback = selectIsolatedModel(response, {})
    if (fallback) return fallback
  }

  const target = wanted.requested ?? wanted.profileDefault
  const providers = [...new Set(availableModels(response).map((model) => model.provider))].sort()
  throw new Error(
    target
      ? `Model ${target.provider}/${target.modelId} is unavailable to the isolated Pi process. Providers listed: ${
        providers.join(', ') || 'none'
      }.`
      : wanted.requestedProvider
      ? `No model from provider ${wanted.requestedProvider} is available to the isolated Pi process. Providers listed: ${
        providers.join(', ') || 'none'
      }.`
      : 'No model is available to run the prompt',
  )
}

/** Waits for a terminal Pi event while bounding failures from a stalled disposable process. */
function waitForPiEvent(pi: PiProcess, type: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error(`Pi event timed out: ${type}`)), 2 * 60_000)
    const onEvent = (event: JsonObject): void => {
      if (event.type === type) finish()
    }
    const onExit = (): void => finish(new Error('Pi exited before completing the prompt'))
    function finish(error?: Error): void {
      clearTimeout(timeout)
      pi.off('event', onEvent)
      pi.off('exit', onExit)
      if (error) reject(error)
      else resolve()
    }
    pi.on('event', onEvent)
    pi.once('exit', onExit)
  })
}
