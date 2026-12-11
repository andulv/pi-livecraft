import type { TerminalScreen } from './types.ts'

/**
 * Pure helpers of the `user_terminal` Pi tool (`pi-extensions/user-terminal.ts`), kept here
 * so they are testable without Pi's runtime packages.
 */

/** Named keys an agent can press after its text, mapped to what a terminal sends for them. */
const namedKeys: Readonly<Record<string, string>> = {
  Enter: '\r',
  Tab: '\t',
  Escape: '\x1b',
  Backspace: '\x7f',
  Delete: '\x1b[3~',
  Up: '\x1b[A',
  Down: '\x1b[B',
  Right: '\x1b[C',
  Left: '\x1b[D',
  Home: '\x1b[H',
  End: '\x1b[F',
  PageUp: '\x1b[5~',
  PageDown: '\x1b[6~',
}

/** Maps a key name (`Enter`, `C-c`) to its bytes; throws on an unknown name. */
export function terminalKeySequence(name: string): string {
  const named = namedKeys[name]
  if (named !== undefined) return named
  const control = /^C-([a-zA-Z])$/.exec(name)
  if (control) return String.fromCharCode(control[1]!.toLowerCase().charCodeAt(0) - 96)
  throw new Error(`Unknown key "${name}". Use ${Object.keys(namedKeys).join(', ')}, or C-<letter>.`)
}

/** Formats a screen as the tool result text: one header line, then the lines as shown. */
export function formatTerminalScreen(screen: TerminalScreen): string {
  const header = [
    `Terminal ${screen.state}, ${screen.cols}x${screen.rows}`,
    `cursor row ${screen.cursor.y + 1} col ${screen.cursor.x + 1}`,
    ...(screen.alternateScreen ? ['full-screen program'] : []),
  ]
    .join(', ')
  return [
    `[${header}]`,
    ...(screen.scrollback.length > 0 ? [...screen.scrollback, '[--- screen ---]'] : []),
    ...screen.screen,
  ]
    .join('\n')
}
