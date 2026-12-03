import { spawn } from 'node:child_process'
import { parseQwenUsage } from '../../../shared/quota-parsers.ts'
import type { QwenQuotaWindow } from '../../../shared/types.ts'
import { measureOperation } from '../diagnostics/operations.ts'

/**
 * What the Bailian CLI answered. `sign-in` means no console session can be renewed on this
 * machine (no CLI, or a profile without AccessKey or OAuth credentials), so the widget keeps its
 * sign-in button; only `usage` and `error` replace the current Qwen reading.
 */
export type QwenCliUsage =
  | { kind: 'usage'; data: QwenQuotaWindow[] }
  | { kind: 'sign-in' }
  | { kind: 'error'; error: string }

const usageTimeoutMs = 60_000
/** Exit code the CLI uses for every authentication failure, including an unrenewable session. */
const authExitCode = 3

/**
 * Reads Token Plan usage through the official CLI. The console session that `bl auth login
 * --console` stores lasts one day and cannot be refreshed, but when the CLI profile holds
 * AccessKey or OAuth credentials the CLI renews the session itself on this very request, so the
 * widget recovers without a browser. The CLI's JSON is kept; its other output is reduced to the
 * error message it reports, never echoed verbatim.
 */
export async function readQwenTokenPlanUsage(
  spawnCli: typeof spawn = spawn,
): Promise<QwenCliUsage> {
  return measureOperation('bailian-cli', 'usage', () => runUsage(spawnCli))
}

function runUsage(spawnCli: typeof spawn): Promise<QwenCliUsage> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const settle = (result: QwenCliUsage) => {
      clearTimeout(timer)
      resolve(result)
    }
    const child = spawnCli('bl', ['usage', 'token-plan', '--output', 'json'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    timer = setTimeout(() => {
      child.kill()
      settle({ kind: 'error', error: 'The Bailian CLI timed out while reading Token Plan usage.' })
    }, usageTimeoutMs)
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf-8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8')
    })
    child.on('error', (error: NodeJS.ErrnoException) => {
      // Without the CLI the sign-in button already explains how to install it.
      settle(
        error.code === 'ENOENT'
          ? { kind: 'sign-in' }
          : { kind: 'error', error: `The Bailian CLI could not start (${error.message}).` },
      )
    })
    child.on('close', (code) => {
      if (code === 0) {
        const data = parseQwenUsage(parseJson(stdout))
        settle(
          data.length > 0
            ? { kind: 'usage', data }
            : { kind: 'error', error: 'The Bailian CLI returned no Token Plan usage.' },
        )
        return
      }
      if (code === authExitCode) {
        settle({ kind: 'sign-in' })
        return
      }
      const message = cliErrorMessage(stdout, stderr)
      settle({
        kind: 'error',
        error: message
          ? `The Bailian CLI could not read Token Plan usage: ${message}`
          : `The Bailian CLI exited with code ${code}.`,
      })
    })
  })
}

/** The CLI reports failures as `{"error":{"code","message","hint"}}` on either stream. */
function cliErrorMessage(stdout: string, stderr: string): string | undefined {
  for (const stream of [stdout, stderr]) {
    for (const candidate of [stream, stream.slice(stream.indexOf('{'))]) {
      const error = (parseJson(candidate) as { error?: { message?: unknown } } | undefined)?.error
      if (typeof error?.message === 'string' && error.message) return error.message.slice(0, 300)
    }
  }
  return undefined
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
