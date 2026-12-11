import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { AtlasServer } from './server.ts'

/**
 * Pi port of Atlas (https://github.com/papapitufo/atlas, see UPSTREAM.md): the skill, builder, viewer, and turn
 * hook are the upstream files; this module maps the Claude Code plugin surface onto Pi.
 *
 * - `/atlas [args]` runs the `atlas` skill, like the plugin's `/atlas`.
 * - `UserPromptSubmit` / `Stop` hooks become `before_agent_start` (user prompts only) / `agent_settled`, feeding
 *   the unchanged `turn-hook.mjs` the same stdin fields Claude Code sends (`cwd`, `session_id`, `prompt`).
 * - Claude artifact publishing becomes `atlas_publish`, which serves `.atlas/` on 127.0.0.1 (see server.ts).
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
  const server = new AtlasServer()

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
      'Serve a repository\'s built atlas page (<repo>/.atlas/atlas.html with diffs.json and source.json) privately on',
      'this computer and return its link. In-page questions go to a fresh, tool-free Pi process.',
      'Run the atlas build first. Calling it again for the same repository keeps the same link.',
    ]
      .join(' '),
    promptSnippet: 'Serve a built atlas page locally and return its link.',
    parameters: Type.Object({
      repo: Type.String({
        description: 'Repository path (absolute or relative to the working directory)',
      }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const repo = resolve(ctx.cwd, params.repo)
      const folder = join(repo, '.atlas')
      if (!existsSync(join(folder, 'atlas.html')) || !statSync(join(folder, 'atlas.html')).isFile())
        throw new Error(
          `No atlas page at ${join(folder, 'atlas.html')}. Run the atlas build first.`,
        )
      const url = await server.publish(repo, folder)
      return {
        content: [{
          type: 'text',
          text: `${url}\nServed by this Pi process; the link stops working when the process ends.`,
        }],
        details: { url },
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

  pi.on('session_shutdown', () => server.close())
}
