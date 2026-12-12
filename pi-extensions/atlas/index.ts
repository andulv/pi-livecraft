import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'

/**
 * Pi port of Atlas (https://github.com/papapitufo/atlas, see UPSTREAM.md): the skill, builder, viewer, and turn
 * hook are the upstream files; this module maps the Claude Code plugin surface onto Pi.
 *
 * - `/atlas [args]` runs the `atlas` skill, like the plugin's `/atlas`.
 * - `UserPromptSubmit` / `Stop` hooks become `before_agent_start` (user prompts only) / `agent_settled`, feeding
 *   the unchanged `turn-hook.mjs` the same stdin fields Claude Code sends (`cwd`, `session_id`, `prompt`).
 * - Claude artifact publishing becomes `atlas_publish`, which checks the build and points at Livecraft's Atlas tab;
 *   Livecraft's backend serves the page (`server/features/atlas/`) and the tab answers in-page questions
 *   (`src/features/atlas/`). The extension itself listens on no port.
 */

const skillDirectory = fileURLToPath(new URL('./skills/atlas', import.meta.url))
const turnHook = join(skillDirectory, 'turn-hook.mjs')
/** Upstream registers both hooks with a 15 s timeout. */
const hookTimeoutMs = 15_000

/**
 * The turn hook records only repositories with `<git top>/.atlas/model.json`. Checking that here first keeps
 * ordinary prompts in other repositories from starting a Node process and Git at all.
 */
function hasAtlas(cwd: string): boolean {
  for (let directory = resolve(cwd);; directory = dirname(directory)) {
    if (existsSync(join(directory, '.git')))
      return existsSync(join(directory, '.atlas', 'model.json'))
    if (dirname(directory) === directory) return false
  }
}

function runTurnHook(
  event: 'start' | 'stop',
  input: { cwd: string; session_id: string; prompt?: string },
): Promise<void> {
  if (!hasAtlas(input.cwd)) return Promise.resolve()
  return new Promise((done) => {
    const child = spawn('node', [turnHook, event], {
      cwd: input.cwd,
      stdio: ['pipe', 'ignore', 'ignore'],
    })
    const timer = setTimeout(() => child.kill('SIGKILL'), hookTimeoutMs)
    child.on('error', () => undefined)
    child.on('close', () => {
      clearTimeout(timer)
      done()
    })
    child.stdin.on('error', () => undefined)
    child.stdin.end(JSON.stringify(input))
  })
}

export default function atlas(pi: ExtensionAPI): void {
  pi.on('resources_discover', () => ({ skillPaths: [skillDirectory] }))

  pi.registerCommand('atlas', {
    description: 'Map this codebase as nested boxes you open in place, with what changed (Atlas)',
    // Claude Code runs a skill's slash command as a request to act. Pi appends the arguments of `/skill:<name>` as
    // the request, so a bare `/atlas` needs one, or the model only reads the instructions.
    handler: async (args) => {
      const request = args?.trim()
        || 'Map the repository in the current directory, or refresh its atlas.'
      pi.sendUserMessage(`/skill:atlas ${request}`, { expandPromptTemplates: true })
    },
  })

  pi.registerTool({
    name: 'atlas_publish',
    label: 'Atlas Publish',
    description: [
      'Check that a repository\'s atlas page is built (<repo>/.atlas/atlas.html) and say where to see it:',
      'the Atlas tab in Livecraft\'s viewer pane, which serves the page and its diffs and answers in-page questions.',
      'Run the atlas build first.',
    ]
      .join(' '),
    promptSnippet: 'Check a built atlas page and say where to see it.',
    parameters: Type.Object({
      repo: Type.String({
        description: 'Repository path (absolute or relative to the working directory)',
      }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const page = join(resolve(ctx.cwd, params.repo), '.atlas', 'atlas.html')
      if (!existsSync(page) || !statSync(page).isFile())
        throw new Error(`No atlas page at ${page}. Run the atlas build first.`)
      const built = statSync(page).mtime.toISOString()
      return {
        content: [{
          type: 'text',
          text: [
            `Built ${page} (${built}).`,
            'To see it: open the Atlas tab in Livecraft\'s viewer pane (the + menu at the end of its tab strip, or "Open Atlas" in',
            'the command palette). An open tab offers Reload when the page is rebuilt.',
          ]
            .join(' '),
        }],
        details: { page, built },
      }
    },
  })

  pi.on('before_agent_start', async (event, ctx) => {
    if (event.messageType !== 'user') return
    await runTurnHook('start', {
      cwd: ctx.cwd,
      session_id: ctx.sessionManager.getSessionId(),
      prompt: event.prompt,
    })
  })

  pi.on('agent_settled', async (_event, ctx) => {
    await runTurnHook('stop', { cwd: ctx.cwd, session_id: ctx.sessionManager.getSessionId() })
  })
}
