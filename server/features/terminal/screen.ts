import type { TerminalScreen } from '../../../shared/types.ts'
import { isObject } from '../../../shared/is-object.ts'
import type { TerminalInputModes } from './mirror.ts'
import type { TerminalSession } from './session.ts'

/** Most scrollback lines one agent read may return. */
const maxScrollbackLines = 1000
/** Output silence after which typed input counts as settled. */
const quietMs = 300
const defaultWaitMs = 2000
const maxWaitMs = 30_000
/** Longest typed text, matching the pane's input cap. */
const maxTextLength = 10_000
const maxKeys = 64

/** Keys whose bytes do not depend on terminal modes. */
const fixedKeys: Readonly<Record<string, string>> = {
  Enter: '\r',
  Tab: '\t',
  Escape: '\x1b',
  Backspace: '\x7f',
  Delete: '\x1b[3~',
  PageUp: '\x1b[5~',
  PageDown: '\x1b[6~',
}

/** Cursor keys: `ESC [ x` normally, `ESC O x` in application cursor-key mode (DECCKM). */
const cursorKeys: Readonly<Record<string, string>> = {
  Up: 'A',
  Down: 'B',
  Right: 'C',
  Left: 'D',
  Home: 'H',
  End: 'F',
}

const keyNames = [...Object.keys(fixedKeys), ...Object.keys(cursorKeys), 'C-<letter>']

/** Validated agent read request. */
export interface TerminalScreenRequest {
  scrollback: number
}

/** Validated agent input: text to type, named keys to press after it, and how long to wait. */
export interface TerminalAgentInput extends TerminalScreenRequest {
  text: string
  keys: string[]
  waitMs: number
}

/** Whether `name` is a key `encodeTerminalKey` understands. */
export function isTerminalKeyName(name: string): boolean {
  return name in fixedKeys || name in cursorKeys || /^C-[a-zA-Z]$/.test(name)
}

/** The bytes a terminal in `modes` sends for a named key. */
export function encodeTerminalKey(name: string, modes: TerminalInputModes): string {
  const fixed = fixedKeys[name]
  if (fixed !== undefined) return fixed
  const cursor = cursorKeys[name]
  if (cursor !== undefined) return (modes.applicationCursorKeys ? '\x1bO' : '\x1b[') + cursor
  const control = /^C-([a-zA-Z])$/.exec(name)
  if (control) return String.fromCharCode(control[1]!.toLowerCase().charCodeAt(0) - 96)
  throw new Error(`Unknown terminal key: ${name}`)
}

/**
 * The bytes for typed text. Multi-line text is sent like a terminal paste: line breaks become
 * carriage returns, wrapped in bracketed-paste markers when the program enabled them, so a
 * shell or REPL takes it as one block instead of running each line as it arrives.
 */
export function encodeTerminalText(text: string, modes: TerminalInputModes): string {
  if (!/[\r\n]/.test(text)) return text
  const lines = text.replace(/\r?\n/g, '\r')
  if (!modes.bracketedPaste) return lines
  // A closing marker inside the text would end the paste early and run the remainder.
  return `\x1b[200~${lines.replaceAll('\x1b[201~', '')}\x1b[201~`
}

/** Validates an untrusted scrollback line count; absent means the visible screen only. */
export function parseScreenScrollback(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return 0
  const lines = typeof value === 'string' ? Number(value) : value
  if (typeof lines !== 'number' || !Number.isInteger(lines) || lines < 0) return null
  return Math.min(lines, maxScrollbackLines)
}

/** Validates an untrusted agent input body; returns an error message for a bad one. */
export function parseTerminalAgentInput(value: unknown): TerminalAgentInput | string {
  if (!isObject(value)) return 'Invalid terminal input'
  const text = value.text ?? ''
  if (typeof text !== 'string' || text.length > maxTextLength) {
    return `text must be a string of at most ${maxTextLength} characters`
  }
  const keys = value.keys ?? []
  if (
    !Array.isArray(keys) || keys.length > maxKeys
    || !keys.every((key): key is string => typeof key === 'string')
  ) return `keys must be an array of at most ${maxKeys} key names`
  const unknown = keys.find((key) => !isTerminalKeyName(key))
  if (unknown !== undefined) return `Unknown key "${unknown}". Use ${keyNames.join(', ')}.`
  if (!text && keys.length === 0) return 'Send text or keys'
  const scrollback = parseScreenScrollback(value.scrollback)
  if (scrollback === null) return 'scrollback must be a non-negative integer'
  const waitMs = value.waitMs ?? defaultWaitMs
  if (typeof waitMs !== 'number' || !Number.isInteger(waitMs) || waitMs < 0) {
    return 'waitMs must be a non-negative integer'
  }
  return { text, keys, scrollback, waitMs: Math.min(waitMs, maxWaitMs) }
}

const offScreen = (session: TerminalSession): TerminalScreen => {
  const status = session.status()
  return {
    name: session.name,
    state: status.state,
    cols: status.cols ?? 80,
    rows: status.rows ?? 24,
    scrollback: [],
    screen: [],
    cursor: { x: 0, y: 0 },
    alternateScreen: false,
  }
}

/** Current screen of one session as an agent reads it, from its mirror; nothing is replayed. */
export async function readTerminalScreen(
  session: TerminalSession,
  request: TerminalScreenRequest,
): Promise<TerminalScreen> {
  const mirror = await session.settledMirror()
  if (!mirror) return offScreen(session)
  return { name: session.name, state: session.status().state, ...mirror.screen(request.scrollback) }
}

/** Serializes agent exchanges per session so one agent's result never shows another's input. */
const exchanges = new WeakMap<TerminalSession, Promise<unknown>>()

/**
 * Types agent input into a live session, encoded for the modes the running program set,
 * waits until its output settles (or `waitMs` passes), then returns the screen. Returns null
 * when the shell is not running.
 */
export function sendTerminalInput(
  session: TerminalSession,
  input: TerminalAgentInput,
): Promise<TerminalScreen | null> {
  const previous = exchanges.get(session) ?? Promise.resolve()
  const exchange = previous.catch(() => undefined).then(async () => {
    const mirror = await session.settledMirror()
    if (!mirror || session.status().state !== 'live') return null
    const modes = mirror.modes
    session.write(
      encodeTerminalText(input.text, modes)
        + input.keys.map((key) => encodeTerminalKey(key, modes)).join(''),
    )
    if (input.waitMs > 0) await session.waitForQuiet(Math.min(quietMs, input.waitMs), input.waitMs)
    return readTerminalScreen(session, input)
  })
  exchanges.set(session, exchange)
  return exchange
}
