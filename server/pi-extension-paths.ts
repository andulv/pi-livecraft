import { fileURLToPath } from 'node:url'

/** Livecraft extensions explicitly loaded in persistent Pi processes. */
export const persistentExtensionPaths = [
  'ask-user-question.ts',
  'quotas.ts',
  'copilot-rate-limits.ts',
  'compaction-telemetry.ts',
  'shub-agents/index.ts',
  'response-controls.ts',
  'session-environment.ts',
  'browser-session.ts',
  'openui-components.ts',
]
  .map((path) => fileURLToPath(new URL(`../pi-extensions/${path}`, import.meta.url)))
