import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DevWatcher } from '../server/dev-watcher.ts'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Polls until the predicate holds, failing instead of hanging if it never does. */
async function until(what: string, predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return
    await sleep(50)
  }
  assert.fail(`timed out waiting for ${what}`)
}

/** A watcher whose child records its start in a file and then idles until it is terminated. */
function fixture(root: string, restarts: (path: string) => boolean) {
  const marker = join(root, 'starts')
  let spawned = 0
  const watcher = new DevWatcher({
    roots: [join(root, 'app')],
    restarts,
    run: () => {
      spawned += 1
      return spawn(
        process.execPath,
        [
          '-e',
          `require('node:fs').appendFileSync(${
            JSON.stringify(marker)
          }, 'x'); setInterval(() => {}, 1000)`,
        ],
        { stdio: 'ignore' },
      )
    },
  })
  return {
    watcher,
    starts: () => (existsSync(marker) ? readFileSync(marker, 'utf8').length : 0),
    spawned: () => spawned,
  }
}

test('restarts on source edits, still after git replaced a file, and not for other files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'livecraft-dev-watcher-'))
  mkdirSync(join(root, 'app', 'nested'), { recursive: true })
  const file = join(root, 'app', 'a.ts')
  writeFileSync(file, '// a\n')
  writeFileSync(join(root, 'app', 'nested', 'deep.ts'), '// deep\n')
  const { watcher, starts } = fixture(root, (path) => path.endsWith('.ts'))
  try {
    watcher.start()
    await until('the first child', () => starts() === 1)

    appendFileSync(file, '// edit\n')
    await until('a restart after an ordinary edit', () => starts() === 2)

    // Replace the file with a new inode, the way git does. Watch mode keeps watching the old
    // inode and misses the edits that follow; that is what this watcher exists for.
    writeFileSync(`${file}.tmp`, '// replaced\n')
    renameSync(`${file}.tmp`, file)
    await until('a restart after the file was replaced', () => starts() === 3)
    appendFileSync(file, '// edit after replacement\n')
    await until('a restart after editing the replaced file', () => starts() === 4)

    appendFileSync(join(root, 'app', 'nested', 'deep.ts'), '// edit\n')
    await until('a restart for a nested file', () => starts() === 5)

    mkdirSync(join(root, 'app', 'later'))
    await sleep(400)
    writeFileSync(join(root, 'app', 'later', 'new.ts'), '// new\n')
    await until('a restart for a file in a directory created after start', () => starts() === 6)

    appendFileSync(join(root, 'app', 'README.md'), 'documentation only\n')
    await sleep(700)
    assert.equal(starts(), 6, 'a file the filter rejects must not restart the child')
  } finally {
    await watcher.stop()
    rmSync(root, { recursive: true, force: true })
  }
})

test('stop() terminates the child, and no change starts another', async () => {
  const root = mkdtempSync(join(tmpdir(), 'livecraft-dev-watcher-'))
  mkdirSync(join(root, 'app'))
  const { watcher, starts, spawned } = fixture(root, () => true)
  try {
    watcher.start()
    await until('the first child', () => starts() === 1)
    const pid = watcher.pid
    assert.notEqual(pid, undefined)
    await watcher.stop()
    assert.equal(watcher.pid, undefined)
    assert.throws(() => process.kill(pid!, 0), 'stop() must terminate the child')
    appendFileSync(join(root, 'app', 'b.ts'), '// edit\n')
    await sleep(700)
    assert.equal(spawned(), 1, 'a change after stop() must not start a child')
  } finally {
    await watcher.stop()
    rmSync(root, { recursive: true, force: true })
  }
})
