/**
 * Reports whether automatic (not user-requested) focus may move to the composer. Moving focus
 * while the user holds a text selection or types elsewhere would redirect copy and paste.
 */
export function canAutoFocusComposer(): boolean {
  const selection = document.getSelection()
  if (selection && !selection.isCollapsed) return false
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || active === document.body) return true
  return !(active.isContentEditable
    || ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)
    || active.closest('.browser-view, .terminal-view'))
}
