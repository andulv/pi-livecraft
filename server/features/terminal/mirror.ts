import xtermSerialize from '@xterm/addon-serialize'
import xtermHeadless from '@xterm/headless'
import type { TerminalScreen } from '../../../shared/types.ts'

const { Terminal } = xtermHeadless
const { SerializeAddon } = xtermSerialize
type HeadlessAddon = Parameters<InstanceType<typeof Terminal>['loadAddon']>[0]

/** Lines the mirror keeps above the screen; viewers restore and agents read from these. */
const mirrorScrollbackLines = 2000

/** Terminal modes that change what typed keys and pasted text must look like. */
export interface TerminalInputModes {
  applicationCursorKeys: boolean
  bracketedPaste: boolean
}

/**
 * Authoritative headless emulator of one shell, fed every output chunk from spawn and every
 * resize, so its screen, scrollback, and modes match what the shell has drawn however long a
 * program runs. Viewers start from its serialized state, agents read it, and it answers
 * terminal queries (cursor position, device attributes) while no viewer is attached.
 */
export class TerminalMirror {
  readonly #terminal: InstanceType<typeof Terminal>
  readonly #serializer = new SerializeAddon()
  #parsedOffset: number
  /** Pending `drained()` resolvers, released on dispose since a disposed terminal never calls back. */
  readonly #drains = new Set<() => void>()

  /**
   * @param startOffset Stream offset of the first chunk the mirror will see.
   * @param onReply Receives the emulator's replies to terminal queries.
   */
  constructor(
    options: { cols: number; rows: number; startOffset: number },
    onReply: (data: string) => void,
  ) {
    this.#terminal = new Terminal({
      cols: options.cols,
      rows: options.rows,
      scrollback: mirrorScrollbackLines,
      allowProposedApi: true,
    })
    // The addon's typings target the DOM terminal; the headless core implements the same API.
    this.#terminal.loadAddon(this.#serializer as unknown as HeadlessAddon)
    this.#parsedOffset = options.startOffset
    this.#terminal.onData(onReply)
  }

  /** Queues one whole output chunk; parsing is asynchronous and in order. */
  write(bytes: Buffer, endOffset: number, onParsed: () => void): void {
    this.#terminal.write(bytes, () => {
      this.#parsedOffset = endOffset
      onParsed()
    })
  }

  resize(cols: number, rows: number): void {
    this.#terminal.resize(cols, rows)
  }

  /** Stream offset of the last chunk fully parsed; always a chunk boundary. */
  get parsedOffset(): number {
    return this.#parsedOffset
  }

  /** Resolves once every queued chunk is parsed. */
  drained(): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        this.#drains.delete(done)
        resolve()
      }
      this.#drains.add(done)
      this.#terminal.write('', done)
    })
  }

  /** Escape sequences that recreate the parsed state (both buffers, cursor, modes) in a fresh terminal. */
  serialize(): string {
    return this.#serializer.serialize()
  }

  get modes(): TerminalInputModes {
    return {
      applicationCursorKeys: this.#terminal.modes.applicationCursorKeysMode,
      bracketedPaste: this.#terminal.modes.bracketedPasteMode,
    }
  }

  /** Plain-text screen plus up to `scrollback` lines above it, as of the last parsed chunk. */
  screen(scrollback: number): Omit<TerminalScreen, 'name' | 'state'> {
    const buffer = this.#terminal.buffer.active
    const lineText = (y: number) => buffer.getLine(y)?.translateToString(true).trimEnd() ?? ''
    const lines: string[] = []
    for (let y = Math.max(0, buffer.baseY - scrollback); y < buffer.baseY; y++) {
      lines.push(lineText(y))
    }
    const screen: string[] = []
    for (let y = 0; y < this.#terminal.rows; y++) screen.push(lineText(buffer.baseY + y))
    // Blank rows below both the cursor and the last text carry no information.
    while (screen.length > buffer.cursorY + 1 && screen.at(-1) === '') screen.pop()
    return {
      cols: this.#terminal.cols,
      rows: this.#terminal.rows,
      scrollback: lines,
      screen,
      cursor: { x: buffer.cursorX, y: buffer.cursorY },
      alternateScreen: buffer.type === 'alternate',
    }
  }

  dispose(): void {
    for (const done of [...this.#drains]) done()
    this.#terminal.dispose()
  }
}
