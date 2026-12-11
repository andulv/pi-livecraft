import assert from 'node:assert/strict'
import test from 'node:test'
import { formatTerminalScreen, terminalKeySequence } from '../shared/terminal-agent.ts'

test('user_terminal maps named and control keys and rejects unknown names', () => {
  assert.equal(terminalKeySequence('Enter'), '\r')
  assert.equal(terminalKeySequence('Up'), '\x1b[A')
  assert.equal(terminalKeySequence('C-c'), '\x03')
  assert.equal(terminalKeySequence('C-D'), '\x04')
  assert.throws(() => terminalKeySequence('F13'), /Unknown key "F13"/)
})

test('user_terminal formats a header, optional scrollback, and the screen', () => {
  const screen = {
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
    '[Terminal live, 80x24, cursor row 3 col 3]\nold\n[--- screen ---]\n$ ls\nREADME.md\n$',
  )
  assert.equal(
    formatTerminalScreen({ ...screen, scrollback: [], alternateScreen: true }).split('\n')[0],
    '[Terminal live, 80x24, cursor row 3 col 3, full-screen program]',
  )
})
