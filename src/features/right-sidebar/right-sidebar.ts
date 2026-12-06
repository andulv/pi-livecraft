export const rightWidgetDefinitions = [
  { id: 'analysis', label: 'Session analysis' },
  { id: 'environment', label: 'Session environment' },
  { id: 'quotas', label: 'Quotas' },
  { id: 'pi-processes', label: 'Pi processes' },
  { id: 'agent-processes', label: 'Agent processes' },
  { id: 'browser', label: 'Browser sessions' },
  { id: 'diagnostics', label: 'Diagnostics' },
  { id: 'pi-extensions', label: 'Pi extensions' },
] as const

export type RightWidget = typeof rightWidgetDefinitions[number]['id']

export function isRightWidget(value: string | null): value is RightWidget {
  return rightWidgetDefinitions.some(({ id }) => id === value)
}

/** Restores saved right-side tools; a moved or retired widget stays collapsed. */
export function readActiveRightWidget(
  value: string | null,
  _legacyGitSidebarCollapsed: string | null,
): RightWidget | null {
  return isRightWidget(value) ? value : null
}

export const defaultRightSidebarWidth = 300
export const minRightSidebarWidth = 220
export const maxRightSidebarWidth = 720

export function clampRightSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return defaultRightSidebarWidth
  return Math.min(maxRightSidebarWidth, Math.max(minRightSidebarWidth, Math.round(width)))
}

export function readRightSidebarWidth(value: string | null): number {
  return value === null ? defaultRightSidebarWidth : clampRightSidebarWidth(Number(value))
}
