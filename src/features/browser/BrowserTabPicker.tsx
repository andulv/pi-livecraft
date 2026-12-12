import { useEffect, useId, useRef, useState } from 'react'
import type { BrowserInstanceTarget } from '../../../shared/types.ts'
import { BrowserSessions, type BrowserSelection } from './BrowserSessions.tsx'
import { useBrowserSessions } from './use-browser-sessions.ts'
import type { useBrowserLifecycle } from './use-browser-lifecycle.ts'

/** Non-modal picker: leave the live page mounted while browsing its siblings. */
export function BrowserTabPicker(
  { target, sessionName, sessionNames, interactive, lifecycle, onSelect, onShowSessions }: {
    target: BrowserInstanceTarget
    sessionName: string
    sessionNames: ReadonlyMap<string, string>
    interactive: boolean
    /** Shared with the viewer toolbar, so a create/close shows in both places. */
    lifecycle: ReturnType<typeof useBrowserLifecycle>
    onSelect: (selection: BrowserSelection) => void
    onShowSessions: () => void
  },
) {
  const [open, setOpen] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const newTabPending = lifecycle.action === `tab:${target.browserId}`
  const closeTabPending = lifecycle.action === `close-tab:${target.pageId}`

  useEffect(() => {
    if (!open) return
    menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const outside = (event: Event): void => {
      if (event.target instanceof Node && !wrapperRef.current?.contains(event.target))
        setOpen(false)
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      buttonRef.current?.focus()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  return (
    <div className='browser-picker' ref={wrapperRef}>
      <button
        className='browser-control browser-icon-control'
        type='button'
        ref={buttonRef}
        onClick={() => setOpen((value) => !value)}
        aria-label='Choose browser tab'
        aria-haspopup='dialog'
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={`Browser sessions · ${sessionName}`}
      >
        ☰
      </button>
      {open && (
        <div
          className='browser-picker-menu'
          ref={menuRef}
          id={menuId}
          role='dialog'
          aria-label='Choose browser tab'
        >
          <div className='browser-picker-actions'>
            <button
              className='browser-control'
              type='button'
              disabled={newTabPending}
              onClick={() => {
                setOpen(false)
                void lifecycle.addTab(target.browserId)
              }}
              title='Open a new tab in this browser'
              aria-label='Open a new tab in this browser'
            >
              {newTabPending ? '…' : 'New tab'}
            </button>
            <button
              className='browser-control browser-close-control'
              type='button'
              disabled={closeTabPending}
              onClick={() => {
                setOpen(false)
                void lifecycle.closeTab(target)
              }}
              title='Close this tab'
              aria-label='Close this tab'
            >
              {closeTabPending ? '…' : 'Close tab'}
            </button>
          </div>
          <button
            className='browser-control browser-picker-session-list'
            type='button'
            onClick={onShowSessions}
          >
            Session list
          </button>
          <BrowserPickerInventory
            target={target}
            sessionNames={sessionNames}
            interactive={interactive}
            lifecycle={lifecycle}
            onSelect={(selection) => {
              setOpen(false)
              buttonRef.current?.focus()
              onSelect(selection)
            }}
          />
        </div>
      )}
    </div>
  )
}

function BrowserPickerInventory({ target, sessionNames, interactive, lifecycle, onSelect }: {
  target: BrowserInstanceTarget
  sessionNames: ReadonlyMap<string, string>
  interactive: boolean
  lifecycle: ReturnType<typeof useBrowserLifecycle>
  onSelect: (selection: BrowserSelection) => void
}) {
  // Mount only while open; the picker adds no background inventory polling.
  const { sessions, error, refresh } = useBrowserSessions(target.workspacePath)
  return (
    <BrowserSessions
      workspacePath={target.workspacePath}
      sessions={sessions}
      sessionNames={sessionNames}
      error={error}
      selection={target}
      interactivePage={interactive ? target : undefined}
      lifecycle={lifecycle}
      onSelect={onSelect}
      onRefresh={refresh}
    />
  )
}
