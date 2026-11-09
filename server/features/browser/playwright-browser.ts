import { createRequire } from 'node:module'
import { isAbsolute } from 'node:path'
import type { JsonObject } from '../../../shared/types.ts'
import { isObject } from '../../../shared/is-object.ts'

/** The small public Playwright API surface used by our viewer; no private page GUIDs. */
export interface PlaywrightCdpSession {
  send(method: string, params?: JsonObject): Promise<JsonObject>
  on(event: string, listener: (params: JsonObject) => void): void
  detach(): Promise<void>
}

/**
 * A JavaScript dialog as reported to this observer. Subscribing to dialogs makes the observer
 * one of their handlers; playwright-cli always is one, so this never changes when they close.
 */
export interface PlaywrightDialog {
  type(): string
  message(): string
  defaultValue(): string
  accept(promptText?: string): Promise<void>
  dismiss(): Promise<void>
}

export interface PlaywrightPage {
  url(): string
  title(): Promise<string>
  isClosed(): boolean
  /** Used only for an explicit close requested in the UI, never as observer cleanup. */
  close(): Promise<void>
  context(): { newCDPSession(page: PlaywrightPage): Promise<PlaywrightCdpSession> }
  on(event: 'close' | 'framenavigated', listener: () => void): void
  on(event: 'dialog' | 'dialogclosed', listener: (dialog: PlaywrightDialog) => void): void
  off(event: 'close' | 'framenavigated', listener: () => void): void
  off(event: 'dialog' | 'dialogclosed', listener: (dialog: PlaywrightDialog) => void): void
}

export interface PlaywrightBrowser {
  contexts(): Array<{ pages(): PlaywrightPage[] }>
  isConnected(): boolean
  on(event: 'disconnected', listener: () => void): void
  /** On a browser obtained through connect(), close disconnects only this client. */
  close(): Promise<void>
}

export interface BrowserDescriptor {
  id: string
  name: string
  workspacePath: string
  endpoint: string
  playwrightLib: string
}

const require = createRequire(import.meta.url)

/**
 * Mirrors upstream tools/utils/connect.ts: load the descriptor's matching Playwright
 * client and call its public connect API. CLI 0.1.23+ supplies local pipe endpoints.
 * Descriptors come only from the local CLI, never from an HTTP request. Loading the
 * matching installation avoids a second dependency and client/server version skew.
 */
export async function connectPlaywrightBrowser(
  descriptor: BrowserDescriptor,
): Promise<PlaywrightBrowser> {
  if (!isAbsolute(descriptor.playwrightLib) || !isAbsolute(descriptor.endpoint)) {
    throw new Error('Expected a local Playwright installation and browser socket')
  }
  const library: unknown = require(descriptor.playwrightLib)
  if (
    !isObject(library) || !isObject(library.chromium)
    || typeof library.chromium.connect !== 'function'
  ) {
    throw new Error('The browser requires a compatible Playwright CLI installation')
  }
  return library.chromium.connect(descriptor.endpoint, { timeout: 5_000 })
}
