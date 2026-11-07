import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { browserCliSessionName } from '../shared/browser-session-name.ts'

/**
 * Fallback Playwright CLI config for agent browsers in any workspace. It hides automation
 * markers (`navigator.webdriver`, `HeadlessChrome` user agent) that make Google sign-in
 * reject the browser. Playwright prefers `--config` and a workspace
 * `.playwright/cli.config.json` over this variable, and a user-provided value is kept.
 */
const defaultPlaywrightConfig = fileURLToPath(
  new URL('./playwright-cli.config.json', import.meta.url),
)

/**
 * Refresh on every logical session change, including pooled-process reuse and forks.
 * Children launched by tools inherit the current identity, not the process's first session.
 */
export default function registerBrowserSession(pi: ExtensionAPI): void {
  pi.on('session_start', async (_event, ctx) => {
    delete process.env.LIVECRAFT_BROWSER_URL
    process.env.PLAYWRIGHT_MCP_CONFIG ??= defaultPlaywrightConfig
    // The same name Livecraft starts a browser under, so a human-opened browser and the
    // agent's next plain `playwright-cli` command address the same session.
    process.env.PLAYWRIGHT_CLI_SESSION = browserCliSessionName(ctx.sessionManager.getSessionId())
    // Playwright scopes names/discovery by this marker, not simply by cwd.
    // Never write configuration or replace an existing workspace marker.
    await mkdir(join(ctx.cwd, '.playwright'), { recursive: true })
  })
}
