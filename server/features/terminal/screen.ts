import xtermHeadless from '@xterm/headless'
import type { TerminalScreen } from '../../../shared/types.ts'
import { isObject } from '../../../shared/is-object.ts'
import { parseTerminalInput, type TerminalSession } from './session.ts'

const { Terminal } = xtermHeadless

/** Most scrollback lines one agent read may return. */
const maxScrollbackLines = 1000
/** Output silence after which a sent command counts as settled. */
const quietMs = 300
const defaultWaitMs = 2000
const maxWaitMs = 30_000

/** Validated agent read request. */
export interface TerminalScreenRequest {
  scrollback: number
}

/** Validated agent input request: bytes to type, then how long to wait for output to settle. */
export interface TerminalAgentInput extends TerminalScreenRequest {
  data: string
  waitMs: number
}

/** Validates an untrusted scrollback line count; absent means the visible screen only. */
export function parseScreenScrollback(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return 0
  const lines = typeof value === 'string' ? Number(value) : value
  if (typeof lines !== 'number' || !Number.isInteger(lines) || lines < 0) return null
  return Math.min(lines, maxScrollbackLines)
}

/** Validates an untrusted agent input body (`data`, optional `waitMs` and `scrollback`). */
export function parseTerminalAgentInput(value: unknown): TerminalAgentInput | null {
  const data = parseTerminalInput(value)
  if (data === null || !isObject(value)) return null
  const scrollback = parseScreenScrollback(value.scrollback)
  if (scrollback === null) return null
  const waitMs = value.waitMs ?? defaultWaitMs
  if (typeof waitMs !== 'number' || !Number.isInteger(waitMs) || waitMs < 0) return null
  return { data, scrollback, waitMs: Math.min(waitMs, maxWaitMs) }
}

/**
 * Renders replayed output as plain text by running it through a headless xterm at the
 * session's current size. Built per call and discarded, so nothing runs while no agent reads.
 * Output older than the replay buffer is gone, and output from before a resize is reflowed
 * at the current size, as in a reconnecting viewer.
 */
export async function renderTerminalScreen(
  output: Buffer,
  options: { cols: number; rows: number; scrollback: number },
): Promise<Omit<TerminalScreen, 'state'>> {
  const terminal = new Terminal({
    cols: options.cols,
    rows: options.rows,
    scrollback: Math.max(options.scrollback, 1),
    allowProposedApi: true,
  })
  try {
    await new Promise<void>((resolve) => terminal.write(output, resolve))
    const buffer = terminal.buffer.active
    const lineText = (y: number) => buffer.getLine(y)?.translateToString(true).trimEnd() ?? ''
    const scrollbackStart = Math.max(0, buffer.baseY - options.scrollback)
    const scrollback: string[] = []
    for (let y = scrollbackStart; y < buffer.baseY; y++) scrollback.push(lineText(y))
    const screen: string[] = []
    for (let y = 0; y < terminal.rows; y++) screen.push(lineText(buffer.baseY + y))
    // Blank rows below both the cursor and the last text carry no information.
    while (screen.length > buffer.cursorY + 1 && screen.at(-1) === '') screen.pop()
    return {
      cols: terminal.cols,
      rows: terminal.rows,
      scrollback,
      screen,
      cursor: { x: buffer.cursorX, y: buffer.cursorY },
      alternateScreen: buffer.type === 'alternate',
    }
  } finally {
    terminal.dispose()
  }
}

/** Current screen of one session, as an agent reads it. */
export async function readTerminalScreen(
  session: TerminalSession,
  request: TerminalScreenRequest,
): Promise<TerminalScreen> {
  const status = session.status()
  const rendered = await renderTerminalScreen(session.bufferedOutput(), {
    cols: status.cols ?? 80,
    rows: status.rows ?? 24,
    scrollback: request.scrollback,
  })
  return { state: status.state, ...rendered }
}

/** Serializes agent exchanges per session so one agent's result never shows another's input. */
const exchanges = new WeakMap<TerminalSession, Promise<unknown>>()

/**
 * Types agent input into a live session, waits until its output settles (or `waitMs`
 * passes), then returns the screen. Returns null when the shell is not running.
 */
export function sendTerminalInput(
  session: TerminalSession,
  input: TerminalAgentInput,
): Promise<TerminalScreen | null> {
  const previous = exchanges.get(session) ?? Promise.resolve()
  const exchange = previous.catch(() => undefined).then(async () => {
    if (session.status().state !== 'live') return null
    session.write(input.data)
    if (input.waitMs > 0) await session.waitForQuiet(Math.min(quietMs, input.waitMs), input.waitMs)
    return readTerminalScreen(session, input)
  })
  exchanges.set(session, exchange)
  return exchange
}
