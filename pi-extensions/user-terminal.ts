import { StringEnum } from '@earendil-works/pi-ai'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { formatTerminalScreen } from '../shared/terminal-agent.ts'
import type { TerminalScreen } from '../shared/types.ts'

/**
 * `user_terminal` lets an agent read and type into the shell in Livecraft's Terminal tab, the
 * one PTY per workspace that every session in that workspace shares. The backend owns the PTY
 * and its emulator mirror, renders the screen, and encodes text and key names for the running
 * program's modes (`server/features/terminal/screen.ts`); this tool only calls its loopback
 * routes. It never starts a shell: an unopened terminal is reported to the agent.
 *
 * Kept to one tool with no prompt snippet or guideline, so it costs sessions that never use
 * it only its declaration. The description carries the "when not bash" rule.
 */

/** The pane's single terminal (`terminalId` in `src/App.tsx`). */
const terminalId = 'main'
const requestMarginMs = 10_000

function backendUrl(path: string): URL {
  return new URL(path, `http://127.0.0.1:${process.env.PI_LIVECRAFT_BACKEND_PORT ?? '43121'}`)
}

const notRunning =
  'The shared terminal is not running. Ask the user to open the Terminal tab in Livecraft.'

async function requestScreen(url: URL, init: RequestInit): Promise<TerminalScreen> {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (error) {
    if (init.signal?.aborted) throw error
    throw new Error(`Livecraft's backend is unreachable at ${url.origin}.`)
  }
  if (response.status === 409) throw new Error(notRunning)
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const message = body && typeof body === 'object' && 'error' in body ? String(body.error) : ''
    throw new Error(
      `Terminal request failed (HTTP ${response.status})${message ? `: ${message}` : ''}`,
    )
  }
  return body as TerminalScreen
}

export default function registerUserTerminal(pi: ExtensionAPI): void {
  pi.registerTool({
    name: 'user_terminal',
    label: 'User Terminal',
    description: [
      'Read or type into the user\'s interactive terminal in Livecraft\'s Terminal tab, shared by all sessions in this',
      'workspace. Use only when the user refers to that terminal or you must interact with a program running in it',
      '(REPL, ssh, TUI, dev server). Run your own commands with bash instead. The user sees everything you type.',
    ]
      .join(' '),
    parameters: Type.Object({
      action: StringEnum(['read', 'send'] as const, {
        description:
          'read: return the screen. send: type, wait for output to settle, return the screen.',
      }),
      text: Type.Optional(Type.String({
        description: 'Literal text to type (send). Multi-line text is sent as one paste.',
      })),
      keys: Type.Optional(
        Type.Array(Type.String(), {
          description:
            'Keys pressed after text (send): Enter, Tab, Escape, Backspace, Delete, Up, Down, Left, '
            + 'Right, Home, End, PageUp, PageDown, or C-<letter> (C-c interrupts).',
        }),
      ),
      scrollback: Type.Optional(
        Type.Integer({
          minimum: 0,
          maximum: 1000,
          description: 'Lines above the screen to include. Default 0.',
        }),
      ),
      waitMs: Type.Optional(
        Type.Integer({
          minimum: 0,
          maximum: 30_000,
          description: 'send: longest wait for output to settle. Default 2000.',
        }),
      ),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const path = `/api/terminal/instances/${terminalId}`
      const waitMs = params.waitMs ?? 2000
      const timeout = AbortSignal.timeout(waitMs + requestMarginMs)
      const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
      let screen: TerminalScreen
      if (params.action === 'read') {
        const url = backendUrl(`${path}/screen`)
        url.searchParams.set('workspacePath', ctx.cwd)
        url.searchParams.set('scrollback', String(params.scrollback ?? 0))
        screen = await requestScreen(url, { signal: requestSignal })
        if (screen.state === 'off') throw new Error(notRunning)
      } else {
        screen = await requestScreen(backendUrl(`${path}/input`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workspacePath: ctx.cwd,
            text: params.text ?? '',
            keys: params.keys ?? [],
            waitMs,
            scrollback: params.scrollback ?? 0,
          }),
          signal: requestSignal,
        })
      }
      return { content: [{ type: 'text', text: formatTerminalScreen(screen) }], details: screen }
    },
  })
}
