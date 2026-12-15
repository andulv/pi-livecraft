import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeTerminalFrame, encodeTerminalFrame } from '../shared/terminal-output.ts'
import {
  cwdFromOsc3008,
  cwdFromOsc7,
  cwdFromTerminalTitle,
} from '../src/features/terminal/terminal-cwd.ts'
import { terminalKeyAction, type TerminalKeyInput } from '../src/features/terminal/terminal-key.ts'

test('terminal Ctrl+C interrupts unless copy semantics take precedence', () => {
  const key = (overrides: Partial<TerminalKeyInput> = {}): TerminalKeyInput => ({
    altKey: false,
    ctrlKey: false,
    key: 'c',
    type: 'keydown',
    metaKey: false,
    shiftKey: false,
    ...overrides,
  })

  assert.equal(terminalKeyAction(key({ ctrlKey: true }), false), 'interrupt')
  assert.equal(terminalKeyAction(key({ ctrlKey: true, type: 'keyup' }), false), 'passthrough')
  assert.equal(terminalKeyAction(key({ ctrlKey: true }), true), 'copy')
  assert.equal(terminalKeyAction(key({ ctrlKey: true, shiftKey: true }), false), 'copy')
  assert.equal(terminalKeyAction(key({ metaKey: true }), false), 'copy')
  assert.equal(terminalKeyAction(key({ altKey: true, ctrlKey: true }), false), 'passthrough')
  assert.equal(terminalKeyAction(key({ ctrlKey: true, key: 'x' }), false), 'passthrough')
})

test('terminal metadata resolves only path-like working directories', () => {
  assert.equal(cwdFromOsc7('file://workstation/home/anders/my%20repo'), '/home/anders/my repo')
  assert.equal(cwdFromOsc7('https://example.test/repo'), null)
  assert.equal(cwdFromOsc3008('start=id;type=shell;cwd=%2Ftmp%2Fdemo'), '/tmp/demo')
  assert.equal(cwdFromOsc3008('start=id;type=command'), null)
  assert.equal(cwdFromTerminalTitle('/home/anders/repo'), '/home/anders/repo')
  assert.equal(cwdFromTerminalTitle('anders@host:/home/anders/repo'), '/home/anders/repo')
  assert.equal(cwdFromTerminalTitle('vim: README.md'), null)
})

test('binary output preserves arbitrary bytes and large big-endian offsets without copying on decode', () => {
  const bytes = Uint8Array.of(0, 0x1b, 0xff, 0xe2)
  const frame = encodeTerminalFrame(2 ** 32 + 3, bytes)
  assert.deepEqual([...frame], [0, 0, 0, 1, 0, 0, 0, 3, ...bytes])
  const decoded = decodeTerminalFrame(frame.buffer)
  assert.deepEqual(decoded, { id: 2 ** 32 + 3, bytes })
  assert.equal(decoded.bytes.buffer, frame.buffer)
  for (const id of [0, Number.MAX_SAFE_INTEGER]) {
    assert.equal(decodeTerminalFrame(encodeTerminalFrame(id, bytes).buffer)?.id, id)
  }
  assert.equal(decodeTerminalFrame(new ArrayBuffer(7)), null)
  assert.equal(decodeTerminalFrame(new ArrayBuffer(8)), null)
  frame[0] = 255
  assert.equal(decodeTerminalFrame(frame.buffer), null)
  assert.throws(() => encodeTerminalFrame(-1, bytes), RangeError)
  assert.throws(() => encodeTerminalFrame(1, new Uint8Array()), RangeError)
})
