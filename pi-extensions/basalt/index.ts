import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent'
import { createProvider, openAICompletionsApi } from '@earendil-works/pi-ai/compat'
import {
  BASALT_PROVIDER_ID,
  basaltRequest,
  type BasaltConnection,
  connection,
  connectionFromContext,
  DEFAULT_BASALT_SERVER_URL,
  inferenceUrl,
  listModels,
  normalizeServerUrl,
  parseServerStatus,
} from './client.ts'
import { isSelectable, toPiModel } from './models.ts'
import { registerBasaltDetails } from './details.ts'
import { registerBasaltProgress } from './progress.ts'
import { registerBasaltSampling } from './sampling.ts'
import { basaltSamplingPresets } from '../../shared/basalt-sampling.ts'

/**
 * Registers the `basalt` provider, whose models and context sizes come from the server's
 * model list, and the `/basalt` command for the server operations that map onto Pi.
 */
export default function registerBasalt(pi: ExtensionAPI): void {
  pi.registerProvider(createBasaltProvider())
  registerBasaltProgress(pi)
  registerBasaltDetails(pi)
  const sampling = registerBasaltSampling(pi)
  pi.registerCommand('basalt', {
    description: 'Basalt: sampling preset, status, load or unload a model, sleep, wake, answer now',
    getArgumentCompletions: (prefix: string) =>
      [...subcommands, ...samplingArguments]
        .filter((name) => name.startsWith(prefix.trimStart()))
        .map((name) => ({ value: name, label: name })),
    handler: async (args, ctx) => {
      const [name = '', ...rest] = args.trim().split(/\s+/).filter(Boolean)
      // A preset is session state, not a server operation, so it needs no connection.
      if (name === 'sampling') return chooseSampling(rest.join(' '), sampling, ctx)
      return runCommand(args.trim(), ctx)
    },
  })
}

const samplingArguments = ['default', ...basaltSamplingPresets.map((preset) => preset.id)]
  .map((preset) => `sampling ${preset}`)

async function chooseSampling(
  argument: string,
  sampling: ReturnType<typeof registerBasaltSampling>,
  ctx: ExtensionCommandContext,
): Promise<void> {
  let name = argument
  if (!name) {
    const labels = new Map([
      ['Default (the model\'s own settings)', 'default'],
      ...basaltSamplingPresets.map((preset) =>
        [
          `${preset.label} (temp ${preset.temperature}, top_p ${preset.top_p}, top_k ${preset.top_k})`,
          preset.id,
        ] as [string, string]
      ),
    ])
    const choice = await ctx.ui.select('Basalt sampling preset', [...labels.keys()])
    if (!choice) return
    name = labels.get(choice) ?? ''
  }
  const error = sampling.select(name, ctx)
  if (error) ctx.ui.notify(error, 'warning')
}

function createBasaltProvider() {
  return createProvider({
    id: BASALT_PROVIDER_ID,
    name: 'Basalt',
    baseUrl: inferenceUrl(DEFAULT_BASALT_SERVER_URL),
    auth: {
      apiKey: {
        name: 'Basalt server',
        login: async (interaction) => {
          const fallback = process.env.BASALT_BASE_URL ?? DEFAULT_BASALT_SERVER_URL
          const serverUrl = normalizeServerUrl(
            (await interaction.prompt({
              type: 'text',
              message: 'Basalt server URL',
              placeholder: fallback,
            }))
              .trim() || fallback,
          )
          const apiKey = (await interaction.prompt({
            type: 'secret',
            message: 'API key (optional)',
          }))
            .trim()
          const statusUrl = (await interaction.prompt({
            type: 'text',
            message: 'Status page URL (optional, defaults to the server URL)',
            placeholder: `${serverUrl}/`,
          }))
            .trim()
          // Fails the login, rather than storing it, when the server or key is wrong.
          await listModels(connection(serverUrl, apiKey, undefined), interaction.signal)
          return {
            type: 'api_key',
            ...(apiKey ? { key: apiKey } : {}),
            env: {
              BASALT_BASE_URL: serverUrl,
              ...(statusUrl ? { BASALT_STATUS_URL: statusUrl } : {}),
            },
          }
        },
        resolve: async ({ ctx, credential }) => {
          const configured = credential?.env?.BASALT_BASE_URL ?? await ctx.env('BASALT_BASE_URL')
          if (!configured?.trim()) return undefined
          const serverUrl = normalizeServerUrl(configured)
          const statusUrl = credential?.env?.BASALT_STATUS_URL ?? await ctx.env('BASALT_STATUS_URL')
          return {
            // The OpenAI client requires a key even when the server checks none.
            auth: {
              apiKey: credential?.key ?? await ctx.env('BASALT_API_KEY') ?? 'basalt',
              baseUrl: inferenceUrl(serverUrl),
            },
            env: {
              ...credential?.env,
              BASALT_BASE_URL: serverUrl,
              ...(statusUrl ? { BASALT_STATUS_URL: statusUrl } : {}),
            },
            source: credential ? 'stored credential' : 'BASALT_BASE_URL',
          }
        },
      },
    },
    models: [],
    // Basalt lists every configured model, loaded or not, and loads one on request.
    fetchModels: async (context) => {
      const credential = context.credential?.type === 'api_key' ? context.credential : undefined
      const configured = credential?.env?.BASALT_BASE_URL ?? process.env.BASALT_BASE_URL
      if (!configured?.trim()) return []
      const server = connection(
        configured,
        credential?.key ?? process.env.BASALT_API_KEY,
        undefined,
      )
      const models = await listModels(server, context.signal)
      return models.filter(isSelectable).map((model) => toPiModel(model, server.serverUrl))
    },
    api: openAICompletionsApi(),
  })
}

const subcommands = [
  'sampling',
  'status',
  'load',
  'unload',
  'sleep',
  'wake',
  'answer-now',
  'page',
] as const

async function runCommand(args: string, ctx: ExtensionCommandContext): Promise<void> {
  const server = await connectionFromContext(ctx)
  if (!server) {
    ctx.ui.notify(
      `Configure Basalt with /login ${BASALT_PROVIDER_ID} or BASALT_BASE_URL`,
      'warning',
    )
    return
  }
  const [name = '', ...rest] = args.split(/\s+/).filter(Boolean)
  const action = name
    ? { name, model: rest.join(' ') || undefined }
    : await chooseAction(server, ctx)
  if (!action) return
  try {
    await runAction(server, action.name, action.model, ctx)
  } catch (error) {
    ctx.ui.notify(`Basalt ${action.name} failed: ${(error as Error).message}`, 'error')
  }
}

async function chooseAction(
  server: BasaltConnection,
  ctx: ExtensionCommandContext,
): Promise<{ name: string; model?: string } | undefined> {
  const status = parseServerStatus(
    await basaltRequest(server, '/v1/status').catch(() => undefined),
  )
  const options = new Map<string, { name: string; model?: string }>()
  options.set('Show status', { name: 'status' })
  for (const model of status?.models ?? []) {
    if (model.status === 'loaded')
      options.set(`Unload ${model.id}`, {
        name: 'unload',
        model: model.id,
      })
    else if (model.status === 'unloaded') {
      options.set(`Load ${model.id}`, { name: 'load', model: model.id })
    }
  }
  if (status?.state === 'asleep') options.set('Wake the server', { name: 'wake' })
  else options.set('Sleep (release the GPU, keep conversations in RAM)', { name: 'sleep' })
  if (status && status.running > 0) {
    options.set('Answer now (end the current thinking)', { name: 'answer-now' })
  }
  options.set('Status page link', { name: 'page' })
  const choice = await ctx.ui.select(
    status ? `Basalt: ${describeState(status)}` : 'Basalt (status unavailable)',
    [...options.keys()],
  )
  return choice ? options.get(choice) : undefined
}

async function runAction(
  server: BasaltConnection,
  name: string,
  model: string | undefined,
  ctx: ExtensionCommandContext,
): Promise<void> {
  switch (name) {
    case 'status': {
      const status = parseServerStatus(await basaltRequest(server, '/v1/status'))
      if (!status) throw new Error('the server did not return a Basalt status')
      ctx.ui.notify(describeStatus(status, server), 'info')
      return
    }
    case 'load':
    case 'unload': {
      ctx.ui.notify(
        `${name === 'load' ? 'Loading' : 'Unloading'} ${model ?? 'the shown model'}…`,
        'info',
      )
      // A load reads the weights and may first wait for a running request, so allow minutes.
      const result = await basaltRequest(server, `/v1/${name}`, {
        method: 'POST',
        body: model ? { model } : {},
        timeoutMs: 15 * 60_000,
      })
      const state = (result as { status?: unknown } | undefined)?.status
      ctx.ui.notify(
        `Basalt ${model ?? 'model'}: ${typeof state === 'string' ? state : 'done'}`,
        'info',
      )
      return
    }
    case 'sleep':
    case 'wake': {
      const result = await basaltRequest(server, `/${name}`, {
        method: 'POST',
        body: {},
        timeoutMs: 5 * 60_000,
      })
      const state = (result as { status?: unknown } | undefined)?.status
      ctx.ui.notify(`Basalt is ${typeof state === 'string' ? state : name}`, 'info')
      return
    }
    case 'answer-now': {
      // The session header targets this session's request, matching what the provider sends.
      await basaltRequest(server, '/v1/answer_now', {
        method: 'POST',
        body: {},
        headers: { 'x-session-affinity': ctx.sessionManager.getSessionId() },
      })
      ctx.ui.notify('Basalt ends the thinking and answers now', 'info')
      return
    }
    case 'page':
      ctx.ui.notify(`Basalt status page: ${server.statusUrl}`, 'info')
      return
    default:
      ctx.ui.notify(`Unknown /basalt action "${name}". Use ${subcommands.join(', ')}.`, 'warning')
  }
}

function describeState(status: NonNullable<ReturnType<typeof parseServerStatus>>): string {
  const model = status.model ?? 'no model'
  if (status.swap) return `loading ${status.swap.to}${percent(status.loadPercent)}`
  if (status.state === 'loading') return `loading ${model}${percent(status.loadPercent)}`
  return `${status.state} · ${model}`
}

function describeStatus(
  status: NonNullable<ReturnType<typeof parseServerStatus>>,
  server: BasaltConnection,
): string {
  const lines = [
    `Basalt ${describeState(status)}`,
    `Requests: ${status.running} running, ${status.queued} queued, ${status.requests} total`,
  ]
  if (status.decodeTokensPerSecond !== undefined) {
    lines.push(
      `Last request: ${status.decodeTokensPerSecond.toFixed(1)} tok/s decode`
        + (status.promptTokensPerSecond === undefined
          ? ''
          : `, ${status.promptTokensPerSecond.toFixed(0)} tok/s prompt`),
    )
  }
  if (status.gpu) {
    lines.push(
      `GPU: ${status.gpu.name}, ${(status.gpu.usedMib / 1024).toFixed(1)}/${
        (status.gpu.totalMib / 1024).toFixed(1)
      } GiB`
        + (status.gpu.utilPercent === undefined ? '' : `, ${status.gpu.utilPercent}% busy`),
    )
  }
  lines.push(`Models: ${status.models.map((model) => `${model.id} (${model.status})`).join(', ')}`)
  lines.push(`Status page: ${server.statusUrl}`)
  return lines.join('\n')
}

function percent(value: number | undefined): string {
  return value === undefined ? '' : ` ${Math.round(value)}%`
}
