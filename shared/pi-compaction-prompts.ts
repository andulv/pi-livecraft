/**
 * Pi's built-in compaction instructions, read from the installed Pi package for display.
 * Pi does not expose them publicly, so every prompt may fail on its own and carries the reason.
 */
export interface PiCompactionPrompt {
  id: 'system' | 'first' | 'update' | 'turnPrefix'
  label: string
  /** Pi's constant name, as found in the installed code. */
  name: string
  text?: string
  error?: string
}

export interface PiCompactionPromptsReport {
  /** Version from the located package.json, when found. */
  version?: string
  packageRoot?: string
  /** Files the prompts were read from, relative to the package root. */
  sources: string[]
  prompts: PiCompactionPrompt[]
  /** Why nothing could be read at all. */
  error?: string
}
