import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  type CompactionInputCapture,
  compactionInputDirectory,
  compactionInputFileName,
  parseCompactionInputCapture,
} from '../shared/compaction-run.ts'

/** Captures are tens to hundreds of KB; refuse anything implausibly large. */
const maxCaptureBytes = 32 * 1024 * 1024

export type CompactionInputRead =
  | { status: 'ok'; capture: CompactionInputCapture }
  | { status: 'invalid-run' | 'missing' | 'too-large' | 'unreadable' }

/**
 * Reads one summarization input captured by `pi-extensions/compaction-telemetry.ts`. The path is
 * derived only from Pi's own session file and a validated run UUID, never from client input.
 */
export async function readCompactionInput(
  sessionFile: string,
  runId: string,
): Promise<CompactionInputRead> {
  const fileName = compactionInputFileName(runId)
  if (!fileName) return { status: 'invalid-run' }
  const path = join(compactionInputDirectory(sessionFile), fileName)
  try {
    if ((await stat(path)).size > maxCaptureBytes) return { status: 'too-large' }
    const capture = parseCompactionInputCapture(JSON.parse(await readFile(path, 'utf8')))
    return capture && capture.runId === runId
      ? { status: 'ok', capture }
      : { status: 'unreadable' }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { status: 'missing' }
      : { status: 'unreadable' }
  }
}
