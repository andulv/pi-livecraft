import type { SessionEnvironmentTool } from './types.ts'

export const maxCatalogWorkspaces = 64

export interface PiInstalledExtension {
  path: string
  source: string
  origin: 'top-level' | 'package'
  baseDir?: string
  /** Configuration result for this scope, not the state of any running session. */
  enabled: boolean
}

export interface PiExtensionCatalogGroup {
  kind: 'builtin' | 'livecraft' | 'user' | 'project'
  path?: string
  extensions: PiInstalledExtension[]
  error?: string
}

export type ObservedExtensionTool = Pick<
  SessionEnvironmentTool,
  'name' | 'description' | 'exposure' | 'definition' | 'params' | 'estimatedContextChars'
>

/** Last known registration metadata, without a session identifier, active state, or any prompt text. */
export interface ObservedExtensionDetails {
  observedAt: number
  commands: string[]
  tools: ObservedExtensionTool[]
}
