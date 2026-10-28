export const defaultWorkspaceSidebarWidth = 360
export const minWorkspaceSidebarWidth = 220
// Matches the right sidebar's upper bound: folder trees, long paths, and plan
// rows need room, and the conversation/file pane keep their own minimums.
export const maxWorkspaceSidebarWidth = 720

export function clampWorkspaceSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return defaultWorkspaceSidebarWidth
  return Math.min(maxWorkspaceSidebarWidth, Math.max(minWorkspaceSidebarWidth, Math.round(width)))
}

export function readWorkspaceSidebarWidth(value: string | null): number {
  return value === null ? defaultWorkspaceSidebarWidth : clampWorkspaceSidebarWidth(Number(value))
}

export function readWorkspaceSidebarCollapsed(value: string | null): boolean {
  return value === 'true'
}
