import { StringEnum } from '@earendil-works/pi-ai'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { formatTerminalScreen, pickSharedTerminal } from '../shared/terminal-agent.ts'
import type { TerminalInstanceInfo, TerminalScreen } from '../shared/types.ts'

/**
 * `user_terminal` lets an agent read and type into the workspace terminals the user shared
 * with agents in Livecraft's Terminal tabs (sharing is off by default). The backend owns each
 * PTY and its emulator mirror, renders the screen, encodes text and key names for the running
 * program's modes, and refuses unshared terminals (`server/features/terminal/`); this tool
 * only picks a shared terminal and calls the loopback routes. It never starts a shell.
 *
 * Kept to one tool with no prompt snippet or guideline, so it costs sessions that never use
 * it only its declaration. The description carries the "when not bash" rule.
 */

const requestMarginMs = 10_000
const listTimeoutMs = 5000

function backendUrl(path: string): URL {
  return new URL(path, `http://127.0.0.1:${process.env.PI_LIVECRAFT_BACKEND_PORT ?? '43121'}`)
}

const notRunning =
  'The shared terminal is not running. Ask the user to open or restart it in Livecraft.'

async function requestJson(url: URL, init: RequestInit): Promise<unknown> {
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
  return body
}

export default function registerUserTerminal(pi: ExtensionAPI): void {
  pi.registerTool({
    name: 'user_terminal',
    label: 'User Terminal',
    description: [
      'Read or type into an interactive terminal the user shared with agents in a Livecraft Terminal tab.',
      'Use only when the user refers to such a terminal or you must interact with a program running in it',
      '(REPL, ssh, TUI, dev server). Run your own commands with bash instead. The user sees everything you type.',
    ]
      .join(' '),
    parameters: Type.Object({
      action: StringEnum(['read', 'send'] as const, {
        description:
          'read: return the screen. send: type, wait for output to settle, return the screen.',
      }),
      terminal: Type.Optional(Type.String({
        description: 'Terminal name; needed only when several are shared.',
      })),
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
      const listUrl = backendUrl('/api/terminal/instances')
      listUrl.searchParams.set('workspacePath', ctx.cwd)
      const listSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(listTimeoutMs)])
        : AbortSignal.timeout(listTimeoutMs)
      const listed = await requestJson(listUrl, { signal: listSignal }) as {
        terminals: TerminalInstanceInfo[]
      }
      const target = pickSharedTerminal(listed.terminals, params.terminal)
      if (typeof target === 'string') throw new Error(target)

      const path = `/api/terminal/instances/${encodeURIComponent(target.id)}`
      const sessionId = ctx.sessionManager.getSessionId()
      const waitMs = params.waitMs ?? 2000
      const timeout = AbortSignal.timeout(waitMs + requestMarginMs)
      const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
      let screen: TerminalScreen
      if (params.action === 'read') {
        const url = backendUrl(`${path}/screen`)
        url.searchParams.set('workspacePath', ctx.cwd)
        url.searchParams.set('scrollback', String(params.scrollback ?? 0))
        url.searchParams.set('sessionId', sessionId)
        screen = await requestJson(url, { signal: requestSignal }) as TerminalScreen
        if (screen.state === 'off') throw new Error(notRunning)
      } else {
        screen = await requestJson(backendUrl(`${path}/input`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workspacePath: ctx.cwd,
            sessionId,
            text: params.text ?? '',
            keys: params.keys ?? [],
            waitMs,
            scrollback: params.scrollback ?? 0,
          }),
          signal: requestSignal,
        }) as TerminalScreen
      }
      return { content: [{ type: 'text', text: formatTerminalScreen(screen) }], details: screen }
    },
  })
}
