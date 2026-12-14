import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { StringEnum } from '@earendil-works/pi-ai'
import { Type } from 'typebox'
import { access, open } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  sessionIdFromFilePath,
  shubAgentSessionName,
  shubMarkerFromEntry,
} from '../../shared/shub-agent-session.ts'
import type { ExtensionSettingGroup } from '../../shared/extension-settings.ts'
import {
  publishExtensionSettings,
  resolveExtensionSettings,
  stringSetting,
} from '../extension-settings-store.ts'
import { subagents } from './agents/index.ts'
import {
  composeSubagentPrompt,
  MAX_REPORT_CHARS,
  pickSubagentModel,
  type SubagentDefinition,
} from './define.ts'
import {
  defaultKeptIdleMs,
  endKeptSessionProcesses,
  KeptSessions,
  type KeptSessionState,
} from './kept-sessions.ts'
import { isPiSessionId } from '../../shared/browser-session-name.ts'
import { shubCompactTokens } from '../../shared/shub-agent-session.ts'
import {
  findShubSessionPath,
  runShubChild,
  type ShubChildResult,
  type ShubProgress,
} from './runner.ts'

const extensionPath = fileURLToPath(import.meta.url)
const extensionDirectory = dirname(extensionPath)
const SESSION_MARKER_EXTENSION = resolve(extensionDirectory, 'session-marker.ts')
const BUDGET_GUARD_EXTENSION = resolve(extensionDirectory, 'budget-guard.ts')
const BROWSER_CLEANUP_EXTENSION = resolve(extensionDirectory, 'browser-cleanup.ts')
const DEFAULT_PI_BIN = 'pi'
const SESSION_HEAD_BYTES = 8192

/** Kept runs of this parent process: their processes, turn counts, and idle timers. */
const keptSessions = new KeptSessions({
  idleMs: defaultKeptIdleMs,
  endSession: endKeptSessionProcesses,
})

/** The result line a kept run adds: how to continue, or that the session has ended. */
function keptNote(
  sessionId: string,
  summary: KeptSessionState & { ended: boolean },
): string {
  const total = `${summary.turns} turn(s), ${
    shubCompactTokens(summary.totalTokens)
  } tokens in total`
  return summary.ended
    ? `\nKept session ended after ${total}.`
    : `\nKept open: ${summary.turns === 1 ? 'turn 1' : `turn ${summary.turns}`} of this session, ${
      shubCompactTokens(summary.totalTokens)
    } tokens so far; ends after ${
      Math.round(defaultKeptIdleMs / 60_000)
    } min idle. Continue with session=${sessionId} and keep_open: true.`
}

export const SHUB_SETTINGS: ExtensionSettingGroup = {
  name: 'shub-agents',
  sourcePath: extensionPath,
  description: 'Runtime path used by bounded delegated agents.',
  settings: [
    {
      id: 'piExecutable',
      label: 'Pi executable',
      description: 'Path of the pi binary used for child runs.',
      type: 'string',
      defaultValue: DEFAULT_PI_BIN,
      env: 'PI_SHUB_PI',
      effect: 'next-call',
      advanced: true,
    },
  ],
}

export default async function registerShubAgents(pi: ExtensionAPI): Promise<void> {
  pi.on('session_start', async () => {
    await publishExtensionSettings(SHUB_SETTINGS)
  })

  for (const agent of subagents) registerSubagent(pi, agent)
}

type SharedRunParameters = {
  effort?: string
  max_chars?: number
  files?: string[]
  images?: string[]
  keep_open?: boolean
  session?: string
}

function registerSubagent<TArguments extends Record<string, unknown>>(
  pi: ExtensionAPI,
  agent: SubagentDefinition<TArguments>,
): void {
  const effortNames = Object.keys(agent.effort)
  const effortParameter = effortNames.length > 1
    ? {
      effort: Type.Optional(
        StringEnum(effortNames as [string, ...string[]], {
          description: effortDescription(agent),
        }),
      ),
    }
    : {}
  const imageParameter = agent.images
    ? {
      images: Type.Optional(
        Type.Array(Type.String(), {
          description: 'Image paths to inspect. Relative paths resolve from the workspace.',
        }),
      ),
    }
    : {}
  const parameters = Type.Object({
    ...agent.parameters.properties,
    ...effortParameter,
    max_chars: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: MAX_REPORT_CHARS,
        default: agent.maxOutputChars,
        description:
          `Maximum characters in the returned report. Pick the size you want: ~1500 for a terse answer, ~6000 for a focused report, ${agent.maxOutputChars}+ for a full investigation. This limits the report, not the investigation.`,
      }),
    ),
    files: Type.Optional(
      Type.Array(Type.String(), {
        description:
          'Paths of text files to read into the subagent prompt. Relative paths resolve from the workspace. Contents are embedded at spawn; the subagent never gets file tools.',
      }),
    ),
    ...imageParameter,
    ...(agent.keepable
      ? {
        keep_open: Type.Optional(
          Type.Boolean({
            description:
              'Keep the processes this run started (its browser, and anything else) running after it ends, for follow-ups through `session`. Default false: everything the run started ends with it.',
          }),
        ),
        session: Type.Optional(
          Type.String({
            description:
              'Continue the kept subagent session with this id, as an earlier result named it, instead of starting a new one: its processes are still running when it was kept open and its earlier turns are in its context. It ends with this run unless keep_open is set again.',
          }),
        ),
      }
      : {}),
  })

  pi.registerTool({
    name: `subagent_${agent.name}`,
    label: agent.name.replaceAll('_', ' '),
    description: effortNames.length === 1
      ? `${agent.description} ${effortDescription(agent)}`
      : agent.description,
    promptSnippet: agent.promptSnippet,
    promptGuidelines: agent.promptGuidelines ? [...agent.promptGuidelines] : undefined,
    parameters,
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const runParams = params as TArguments & SharedRunParameters
      const effortName = runParams.effort ?? agent.defaultEffort
      const effort = agent.effort[effortName]
      if (!effort) throw new Error(`Unknown effort '${effortName}'.`)
      const maxOutputChars = runParams.max_chars ?? agent.maxOutputChars
      if (runParams.session !== undefined && !isPiSessionId(runParams.session)) {
        throw new Error('`session` must be the session id an earlier kept result named.')
      }
      // Nothing is implied on a follow-up: only an explicit keep_open keeps the processes.
      const keepOpen = agent.keepable !== undefined && (runParams.keep_open ?? false)
      const ownTask = agent.task(runParams).trim()
      if (!ownTask) throw new Error('Subagent task must not be empty.')
      const task = runParams.session && agent.keepable
        ? `${agent.keepable.trim()}\n\n${ownTask}`
        : ownTask

      const settings = await resolveExtensionSettings(SHUB_SETTINGS)
      const piExecutable = stringSetting(settings, 'piExecutable') ?? DEFAULT_PI_BIN
      for (const extension of agent.extensions ?? []) await access(extension)

      const files: string[] = []
      for (const file of runParams.files ?? []) {
        const filePath = resolve(ctx.cwd, file.replace(/^@/, ''))
        await access(filePath)
        files.push(filePath)
      }

      const images: string[] = []
      for (const image of runParams.images ?? []) {
        const imagePath = resolve(ctx.cwd, image.replace(/^@/, ''))
        await access(imagePath)
        images.push(imagePath)
      }

      const ownerSessionId = sessionIdFromFilePath(ctx.sessionManager.getSessionFile())
      const attemptModels = agent.modelSelection === 'random'
        ? [pickSubagentModel(agent.models, 'random', Math.random())]
        : [...agent.models]
      let ranModel = attemptModels[0]
      const report = (progress: ShubProgress): void => {
        onUpdate?.({
          content: [{ type: 'text', text: progress.text }],
          details: {
            agent: agent.name,
            cwd: ctx.cwd,
            model: ranModel,
            effort: effortName,
            timeoutMs: effort.timeoutMs,
            maxOutputChars,
            sessionId: progress.sessionId,
            ownerSessionId,
            turnCount: progress.turnCount,
            toolCount: progress.toolCount,
            softToolCalls: effort.softToolCalls,
            hardToolCalls: effort.hardToolCalls,
            totalTokens: progress.totalTokens,
            contextTokens: progress.contextTokens,
            costUsd: progress.costUsd,
            elapsedMs: progress.elapsedMs,
          },
        })
      }

      const runAttempt = (model: string): Promise<ShubChildResult> =>
        runShubChild({
          piExecutable,
          extensions: [
            SESSION_MARKER_EXTENSION,
            BUDGET_GUARD_EXTENSION,
            BROWSER_CLEANUP_EXTENSION,
            resolve(extensionDirectory, '../browser-session.ts'),
            ...(agent.extensions ?? []),
          ],
          tools: [...agent.tools],
          providerArgs: [...(agent.providerArgs ?? [])],
          providerEnv: { ...(agent.providerEnv ?? {}) },
          cwd: ctx.cwd,
          task,
          files,
          images,
          ownerSessionId,
          agentName: agent.name,
          sessionName: shubAgentSessionName(agent.name, task),
          systemPrompt: composeSubagentPrompt(
            agent.systemPrompt,
            effortName,
            effort,
            maxOutputChars,
          ),
          model,
          thinking: agent.thinking,
          effort: effortName,
          softToolCalls: effort.softToolCalls,
          hardToolCalls: effort.hardToolCalls,
          timeoutMs: effort.timeoutMs,
          maxOutputChars,
          omitFailureEvidence: agent.omitFailureEvidence,
          sessionId: runParams.session,
          keepOpen,
          signal,
          onProgress: report,
        })

      // Only provider-shaped failures (model/provider/startup errors without a
      // report) justify falling back to the next declared model; timeouts and
      // other failures are final, and caller cancellation always stops.
      let result = await runAttempt(ranModel)
      for (let index = 1; result.providerError && index < attemptModels.length; index++) {
        ranModel = attemptModels[index]
        onUpdate?.({
          content: [{
            type: 'text',
            text: `${agent.name}: falling back to ${ranModel}.`,
          }],
        })
        result = await runAttempt(ranModel)
      }

      const sessionPath = result.sessionId
        ? await findShubSessionPath(ctx.cwd, result.sessionId, ctx.sessionManager.getSessionFile())
        : undefined
      const ownershipMarker = sessionPath ? await sessionHasMarker(sessionPath) : false
      // A kept run is recorded before its outcome is judged, so a failed first run that left
      // processes behind still gets its idle timer.
      const kept = agent.keepable && result.sessionId && (keepOpen || runParams.session)
        ? await keptSessions.record(result.sessionId, {
          agentName: agent.name,
          totalTokens: result.totalTokens,
          costUsd: result.costUsd,
          keepOpen,
        })
        : undefined
      const keptLine = kept && result.sessionId ? keptNote(result.sessionId, kept) : ''
      const body = result.text.trim() || result.stderr.trim()
      const truncated = body.length > maxOutputChars
      const brief = truncated
        ? `${body.slice(0, maxOutputChars)}\n\n[Output truncated at ${maxOutputChars} characters.]`
        : body

      if (result.code !== 0 || !result.text.trim()) {
        const reason = result.code !== 0
          ? `subagent_${agent.name} failed with exit code ${result.code}.`
          : `subagent_${agent.name} completed without a report.`
        if (agent.omitFailureEvidence) {
          throw new Error(`${reason}${sessionPath ? `\nSession: ${sessionPath}` : ''}${keptLine}`)
        }
        throw new Error(`${brief || reason}${keptLine}`)
      }

      const header = `${agent.name} [${effortName}] · ${
        Math.round(result.elapsedMs / 1000)
      }s · ${result.toolCount} tool calls · ${result.totalTokens} tokens · $${
        result.costUsd.toFixed(4)
      }${sessionPath ? `\nSession: ${sessionPath}` : ''}${keptLine}${
        ownershipMarker
          ? ''
          : '\nOwnership marker missing: this session will not group under its owner.'
      }`

      return {
        content: [{ type: 'text', text: `${header}\n\n${brief}` }],
        details: {
          agent: agent.name,
          cwd: ctx.cwd,
          model: ranModel,
          effort: effortName,
          timeoutMs: effort.timeoutMs,
          maxOutputChars,
          sessionId: result.sessionId,
          sessionPath,
          ownerSessionId,
          ownershipMarker,
          turnCount: result.turnCount,
          toolCount: result.toolCount,
          softToolCalls: effort.softToolCalls,
          hardToolCalls: effort.hardToolCalls,
          totalTokens: result.totalTokens,
          contextTokens: result.contextTokens,
          costUsd: result.costUsd,
          elapsedMs: result.elapsedMs,
          truncated,
          ...(kept ? { keptOpen: !kept.ended, keptTurns: kept.turns } : {}),
          outputChars: brief.length,
          stderr: result.stderr.slice(0, 10_000),
        },
      }
    },
  })
}

function effortDescription(agent: SubagentDefinition): string {
  const levels = Object.entries(agent.effort).map(([name, effort]) => {
    const thinking = agent.thinkingByEffort?.[name]
    return `${name} (${
      Math.round(effort.timeoutMs / 1000)
    }s, ${effort.softToolCalls}/${effort.hardToolCalls} tool calls${
      thinking ? `, ${thinking} thinking` : ''
    })`
  })
  return `Effort: ${levels.join(', ')}. Default: ${agent.defaultEffort}.`
}

async function sessionHasMarker(sessionPath: string): Promise<boolean> {
  try {
    const handle = await open(sessionPath, 'r')
    try {
      const buffer = Buffer.alloc(SESSION_HEAD_BYTES)
      const { bytesRead } = await handle.read(buffer, 0, SESSION_HEAD_BYTES, 0)
      for (const line of buffer.toString('utf8', 0, bytesRead).split('\n')) {
        try {
          if (shubMarkerFromEntry(JSON.parse(line))) return true
        } catch {
          // Ignore the trailing partial line in the bounded session head.
        }
      }
      return false
    } finally {
      await handle.close()
    }
  } catch {
    return false
  }
}
