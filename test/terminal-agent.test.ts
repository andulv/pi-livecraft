import assert from 'node:assert/strict'
import test from 'node:test'
import { formatTerminalScreen, pickSharedTerminal } from '../shared/terminal-agent.ts'
import type { TerminalInstanceInfo } from '../shared/types.ts'

test('user_terminal formats a header, optional scrollback, and the screen', () => {
  const screen = {
    name: 'dev server',
    state: 'live' as const,
    cols: 80,
    rows: 24,
    scrollback: ['old'],
    screen: ['$ ls', 'README.md', '$'],
    cursor: { x: 2, y: 2 },
    alternateScreen: false,
  }
  assert.equal(
    formatTerminalScreen(screen),
    '[Terminal "dev server" live, 80x24, cursor row 3 col 3]\nold\n[--- screen ---]\n$ ls\nREADME.md\n$',
  )
  assert.equal(
    formatTerminalScreen({ ...screen, scrollback: [], alternateScreen: true }).split('\n')[0],
    '[Terminal "dev server" live, 80x24, cursor row 3 col 3, full-screen program]',
  )
})

test('user_terminal only addresses terminals the user shared', () => {
  const terminal = (id: string, name: string, shared: boolean): TerminalInstanceInfo => ({
    id,
    name,
    shared,
    state: 'live',
  })
  const one = [terminal('t1', 'Terminal 1', false), terminal('t2', 'Dev server', true)]
  assert.equal((pickSharedTerminal(one, undefined) as TerminalInstanceInfo).id, 't2')
  assert.equal((pickSharedTerminal(one, 'dev SERVER') as TerminalInstanceInfo).id, 't2')
  assert.equal((pickSharedTerminal(one, 't2') as TerminalInstanceInfo).id, 't2')
  assert.match(
    String(pickSharedTerminal(one, 'Terminal 1')),
    /No shared terminal is called "Terminal 1"\. Shared terminals: "Dev server"/,
  )

  assert.match(
    String(pickSharedTerminal([terminal('t1', 'Terminal 1', false)], undefined)),
    /No terminal is shared with agents/,
  )
  const two = [...one, terminal('t3', 'REPL', true)]
  assert.match(
    String(pickSharedTerminal(two, undefined)),
    /Several terminals are shared: "Dev server", "REPL"/,
  )
  assert.equal((pickSharedTerminal(two, 'repl') as TerminalInstanceInfo).id, 't3')
})
