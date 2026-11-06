import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

/**
 * Refresh on every logical session change, including pooled-process reuse and forks.
 * Children launched by tools inherit the current identity, not the process's first session.
 */
export default function registerBrowserSession(pi: ExtensionAPI): void {
  pi.on('session_start', async (_event, ctx) => {
    delete process.env.LIVECRAFT_BROWSER_URL
    process.env.PLAYWRIGHT_CLI_SESSION = `livecraft-${ctx.sessionManager.getSessionId()}`
    // Playwright scopes names/discovery by this marker, not simply by cwd.
    // Never write configuration or replace an existing workspace marker.
    await mkdir(join(ctx.cwd, '.playwright'), { recursive: true })
  })
}
