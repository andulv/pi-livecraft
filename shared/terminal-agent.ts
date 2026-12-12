import type { TerminalInstanceInfo, TerminalScreen } from './types.ts'

/**
 * Pure parts of the `user_terminal` Pi tool (`pi-extensions/user-terminal.ts`), kept here so
 * they are testable without Pi's runtime packages.
 */

/**
 * Chooses the terminal an agent addresses: the one it names (by name, case-insensitively, or
 * by ID), or the only shared one. Returns the reason as text when there is no single choice.
 */
export function pickSharedTerminal(
  terminals: readonly TerminalInstanceInfo[],
  requested: string | undefined,
): TerminalInstanceInfo | string {
  const shared = terminals.filter((terminal) => terminal.shared)
  const names = shared.map((terminal) => `"${terminal.name}"`).join(', ')
  if (requested?.trim()) {
    const wanted = requested.trim().toLowerCase()
    const match = shared.find((terminal) =>
      terminal.name.toLowerCase() === wanted || terminal.id === requested.trim()
    )
    if (match) return match
    return shared.length > 0
      ? `No shared terminal is called "${requested.trim()}". Shared terminals: ${names}.`
      : noSharedTerminal
  }
  if (shared.length === 1) return shared[0]!
  if (shared.length === 0) return noSharedTerminal
  return `Several terminals are shared: ${names}. Pass terminal with one of these names.`
}

const noSharedTerminal =
  'No terminal is shared with agents. Ask the user to turn on "Share with agents" in a Livecraft terminal tab.'

/** Formats a screen as the tool result text: one header line, then the lines as shown. */
export function formatTerminalScreen(screen: TerminalScreen): string {
  const header = [
    `Terminal "${screen.name}" ${screen.state}, ${screen.cols}x${screen.rows}`,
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
