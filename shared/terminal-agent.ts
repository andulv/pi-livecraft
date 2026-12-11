import type { TerminalScreen } from './types.ts'

/**
 * Result formatting of the `user_terminal` Pi tool (`pi-extensions/user-terminal.ts`), kept
 * here so it is testable without Pi's runtime packages.
 */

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
