import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

/** One tab of the viewer strip, whatever it shows. */
export interface ViewerTabItem {
  id: string
  label: string
  /** Dimmed disambiguation after the label, such as the folder of a same-named file. */
  detail?: string
  /** Full description for the tooltip, such as the file path. */
  title: string
  icon: ReactNode
  /** Set on terminal tabs: enables rename, sharing, and restart. */
  terminal?: { id: string; shared: boolean }
}

/** What the + menu offers. */
export interface ViewerLauncher {
  onNewTerminal: () => void
  /** False at the backend's per-workspace terminal cap. */
  canCreateTerminal: boolean
  onOpenBrowser: () => void
  atlas?: { label: string; icon: ReactNode; onOpen: () => void }
  /** Terminals with no tab here: closed tabs whose shell was kept, or opened in another window. */
  runningTerminals: ReadonlyArray<{ id: string; name: string; shared: boolean }>
  onReopenTerminal: (terminalId: string) => void
  /** Called when the menu opens, so the terminal list can refresh. */
  onMenuOpen: () => void
}

export interface ViewerTerminalTabActions {
  onRename: (terminalId: string, name: string) => void
  onSharedChange: (terminalId: string, shared: boolean) => void
  onRestart: (terminalId: string) => void
}

const terminalCapHint = 'This workspace has the most terminals allowed'

type OpenMenu =
  | { kind: 'launcher' }
  | { kind: 'tab'; tabId: string; x: number; y: number }

/**
 * The viewer's single tab strip: every open file, diff, terminal, browser, and Atlas tab in
 * the order they were opened, and one fixed + button that opens new ones. Right-click (or
 * Shift+F10) on a tab shows its actions; middle-click closes it; double-click keeps a preview
 * tab open, or renames a terminal.
 */
export function ViewerTabStrip({
  activeTabId,
  launcher,
  onActivate,
  onCloseTabs,
  onPin,
  previewTabId,
  tabs,
  terminalActions,
}: {
  activeTabId: string | null
  launcher: ViewerLauncher
  onActivate: (tabId: string) => void
  onCloseTabs: (tabIds: string[]) => void
  onPin: (tabId: string) => void
  previewTabId: string | null
  tabs: readonly ViewerTabItem[]
  terminalActions: ViewerTerminalTabActions
}) {
  const [menu, setMenu] = useState<OpenMenu | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const addButtonRef = useRef<HTMLButtonElement>(null)
  const menuTriggerRef = useRef<HTMLElement | null>(null)
  const stripRef = useRef<HTMLDivElement>(null)

  // Keep the active tab visible, including tabs opened past the edge or widened by a badge.
  useEffect(() => {
    if (!activeTabId) return
    const tab = stripRef.current?.querySelector<HTMLElement>(
      `[data-tab-id="${CSS.escape(activeTabId)}"]`,
    )
    tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeTabId, tabs])

  function openTabMenu(tabId: string, x: number, y: number, trigger: HTMLElement): void {
    menuTriggerRef.current = trigger
    setMenu({ kind: 'tab', tabId, x, y })
  }

  function onTabContextMenu(tabId: string, event: ReactMouseEvent<HTMLElement>): void {
    event.preventDefault()
    openTabMenu(tabId, event.clientX, event.clientY, event.currentTarget)
  }

  function onTabKeyDown(tabId: string, event: ReactKeyboardEvent<HTMLButtonElement>): void {
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault()
      const rect = event.currentTarget.getBoundingClientRect()
      openTabMenu(tabId, rect.left, rect.bottom, event.currentTarget)
      return
    }
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault()
      const index = tabs.findIndex((tab) => tab.id === tabId)
      const step = event.key === 'ArrowRight' ? 1 : -1
      const next = tabs[(index + step + tabs.length) % tabs.length]
      if (!next) return
      onActivate(next.id)
      const selector = `[data-tab-id="${CSS.escape(next.id)}"] [role='tab']`
      stripRef.current?.querySelector<HTMLElement>(selector)?.focus()
    }
  }

  function closeMenu(): void {
    setMenu(null)
    menuTriggerRef.current?.focus()
  }

  function toggleLauncher(): void {
    if (menu?.kind === 'launcher') {
      setMenu(null)
      return
    }
    menuTriggerRef.current = addButtonRef.current
    launcher.onMenuOpen()
    setMenu({ kind: 'launcher' })
  }

  const menuTab = menu?.kind === 'tab' ? tabs.find((tab) => tab.id === menu.tabId) : undefined
  const menuTabIndex = menuTab ? tabs.indexOf(menuTab) : -1
  const menuTerminal = menuTab?.terminal
  function toggleMenuTerminalShared(): void {
    setMenu(null)
    if (menuTerminal) terminalActions.onSharedChange(menuTerminal.id, !menuTerminal.shared)
  }
  function tabIdsAfter(index: number): string[] {
    return tabs.slice(index + 1).map((tab) => tab.id)
  }
  function closeFromMenu(tabIds: string[]): void {
    setMenu(null)
    onCloseTabs(tabIds)
  }
  function closeOthersFromMenu(): void {
    if (!menuTab) return
    closeFromMenu(tabs.flatMap((tab) => tab.id === menuTab.id ? [] : [tab.id]))
    onActivate(menuTab.id)
  }
  function renameMenuTab(): void {
    setMenu(null)
    if (menuTab) setRenaming(menuTab.id)
  }
  function keepMenuTabOpen(): void {
    setMenu(null)
    if (menuTab) onPin(menuTab.id)
  }
  function restartMenuTerminal(): void {
    setMenu(null)
    if (menuTerminal) terminalActions.onRestart(menuTerminal.id)
  }

  return (
    <div className='viewer-tabbar'>
      <div aria-label='Open tabs' className='file-tabs' ref={stripRef} role='tablist'>
        {tabs.map((tab) => {
          const active = tab.id === activeTabId
          const preview = tab.id === previewTabId
          return (
            <div
              className={`file-tab${active ? ' active' : ''}${preview ? ' preview' : ''}`}
              data-tab-id={tab.id}
              key={tab.id}
              onAuxClick={(event) => {
                if (event.button !== 1) return
                event.preventDefault()
                onCloseTabs([tab.id])
              }}
              onContextMenu={(event) => onTabContextMenu(tab.id, event)}
            >
              {renaming === tab.id && tab.terminal
                ? (
                  <TabRenameField
                    icon={tab.icon}
                    initialName={tab.label}
                    onDone={(name) => {
                      setRenaming(null)
                      if (name && name !== tab.label && tab.terminal) {
                        terminalActions.onRename(tab.terminal.id, name)
                      }
                    }}
                  />
                )
                : (
                  <button
                    aria-selected={active}
                    onClick={() => onActivate(tab.id)}
                    onDoubleClick={() => {
                      if (tab.terminal) setRenaming(tab.id)
                      else onPin(tab.id)
                    }}
                    onKeyDown={(event) => onTabKeyDown(tab.id, event)}
                    role='tab'
                    tabIndex={active || (!activeTabId && tab === tabs[0]) ? 0 : -1}
                    title={tab.title}
                    type='button'
                  >
                    <span aria-hidden='true' className='file-tab-icon'>{tab.icon}</span>
                    <span className='file-tab-label'>{tab.label}</span>
                    {tab.detail && <span className='file-tab-detail'>{tab.detail}</span>}
                    {tab.terminal?.shared && (
                      <span
                        aria-label='Shared with agents'
                        className='file-tab-shared'
                        role='img'
                        title='Shared with agents'
                      />
                    )}
                  </button>
                )}
              <button
                aria-label={`Close ${tab.label}`}
                className='file-tab-close'
                onClick={() => onCloseTabs([tab.id])}
                tabIndex={-1}
                title={tab.terminal ? 'Close and end this terminal' : 'Close'}
                type='button'
              >
                ×
              </button>
            </div>
          )
        })}
      </div>
      <div className='viewer-tabbar-actions'>
        <button
          aria-expanded={menu?.kind === 'launcher'}
          aria-haspopup='menu'
          aria-label='Open a terminal, browser, or Atlas'
          className='viewer-tab-add'
          onClick={toggleLauncher}
          ref={addButtonRef}
          title='Open a terminal, browser, or Atlas'
          type='button'
        >
          <PlusIcon />
        </button>
      </div>
      {menu?.kind === 'launcher' && (
        <ViewerMenu
          anchor={addButtonRef.current}
          label='Open in viewer'
          onClose={closeMenu}
        >
          <button
            disabled={!launcher.canCreateTerminal}
            onClick={() => {
              setMenu(null)
              launcher.onNewTerminal()
            }}
            role='menuitem'
            title={launcher.canCreateTerminal ? undefined : terminalCapHint}
            type='button'
          >
            <TerminalGlyph />
            New terminal
          </button>
          <button
            onClick={() => {
              setMenu(null)
              launcher.onOpenBrowser()
            }}
            role='menuitem'
            type='button'
          >
            <GlobeGlyph />
            Browser
          </button>
          {launcher.atlas && (
            <button
              onClick={() => {
                setMenu(null)
                launcher.atlas?.onOpen()
              }}
              role='menuitem'
              type='button'
            >
              {launcher.atlas.icon}
              {launcher.atlas.label}
            </button>
          )}
          {launcher.runningTerminals.length > 0 && (
            <>
              <div className='viewer-menu-heading' role='presentation'>Other terminals</div>
              {launcher.runningTerminals.map((terminal) => (
                <button
                  key={terminal.id}
                  onClick={() => {
                    setMenu(null)
                    launcher.onReopenTerminal(terminal.id)
                  }}
                  role='menuitem'
                  type='button'
                >
                  <TerminalGlyph />
                  <span className='viewer-menu-label'>{terminal.name}</span>
                  {terminal.shared && <span className='viewer-menu-tag'>shared</span>}
                </button>
              ))}
            </>
          )}
        </ViewerMenu>
      )}
      {menu?.kind === 'tab' && menuTab && (
        <ViewerMenu label={`${menuTab.label} actions`} onClose={closeMenu} point={menu}>
          <TabActions
            canCloseOthers={tabs
              .length > 1}
            canCloseRight={menuTabIndex < tabs
                  .length - 1}
            onClose={() =>
              closeFromMenu([
                menuTab
                  .id,
              ])}
            onCloseOthers={closeOthersFromMenu}
            onCloseRight={() =>
              closeFromMenu(tabIdsAfter(menuTabIndex))}
            onKeepOpen={menuTab
                .id === previewTabId
              ? keepMenuTabOpen
              : undefined}
            onRename={renameMenuTab}
            onRestart={restartMenuTerminal}
            onToggleShared={toggleMenuTerminalShared}
            terminal={menuTerminal}
          />
        </ViewerMenu>
      )}
    </div>
  )
}

/** A tab's context-menu items; terminal tabs add rename, sharing, and restart. */
function TabActions({
  canCloseOthers,
  canCloseRight,
  onClose,
  onCloseOthers,
  onCloseRight,
  onKeepOpen,
  onRename,
  onRestart,
  onToggleShared,
  terminal,
}: {
  canCloseOthers: boolean
  canCloseRight: boolean
  onClose: () => void
  onCloseOthers: () => void
  onCloseRight: () => void
  /** Present on a preview tab. */
  onKeepOpen?: () => void
  onRename: () => void
  onRestart: () => void
  onToggleShared: () => void
  terminal?: { shared: boolean }
}) {
  return (
    <>
      {terminal && (
        <>
          <button onClick={onRename} role='menuitem' type='button'>Rename…</button>
          <button
            aria-checked={terminal.shared}
            onClick={onToggleShared}
            role='menuitemcheckbox'
            type='button'
          >
            <span className='viewer-menu-label'>Share with agents</span>
            <span aria-hidden='true' className='viewer-menu-check'>{terminal.shared && '✓'}</span>
          </button>
          <button onClick={onRestart} role='menuitem' type='button'>Restart shell</button>
          <div className='viewer-menu-separator' role='separator' />
        </>
      )}
      {onKeepOpen && <button onClick={onKeepOpen} role='menuitem' type='button'>Keep open</button>}
      <button onClick={onClose} role='menuitem' type='button'>Close</button>
      <button disabled={!canCloseOthers} onClick={onCloseOthers} role='menuitem' type='button'>
        Close others
      </button>
      <button disabled={!canCloseRight} onClick={onCloseRight} role='menuitem' type='button'>
        Close tabs to the right
      </button>
    </>
  )
}

/** Inline name field that replaces a terminal tab's label while renaming. */
function TabRenameField({ icon, initialName, onDone }: {
  icon: ReactNode
  initialName: string
  onDone: (name: string | null) => void
}) {
  const [value, setValue] = useState(initialName)
  const doneRef = useRef(false)
  const finish = (name: string | null): void => {
    if (doneRef.current) return
    doneRef.current = true
    onDone(name)
  }
  return (
    <span className='file-tab-rename'>
      <span aria-hidden='true' className='file-tab-icon'>{icon}</span>
      <input
        aria-label='Terminal name'
        autoFocus
        maxLength={40}
        onBlur={() => finish(value.trim() || null)}
        onChange={(event) => setValue(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            finish(value.trim() || null)
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            finish(null)
          }
        }}
        size={Math.max(8, value.length)}
        value={value}
      />
    </span>
  )
}

/**
 * A small action menu at a pointer position or under an anchor's right edge. It takes focus,
 * moves with the arrow keys, and closes on Escape, Tab, or a pointer press outside it.
 */
function ViewerMenu({ anchor, children, label, onClose, point }: {
  anchor?: HTMLElement | null
  children: ReactNode
  label: string
  onClose: () => void
  point?: { x: number; y: number }
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)

  useLayoutEffect(() => {
    const menu = ref.current
    if (!menu) return
    const { width, height } = menu.getBoundingClientRect()
    const anchorRect = anchor?.getBoundingClientRect()
    const x = anchorRect ? anchorRect.right - width : point?.x ?? 0
    const y = anchorRect ? anchorRect.bottom + 4 : point?.y ?? 0
    setPosition({
      left: Math.min(Math.max(8, x), Math.max(8, window.innerWidth - width - 8)),
      top: Math.min(Math.max(8, y), Math.max(8, window.innerHeight - height - 8)),
    })
    menu.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus()
  }, [anchor, point])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || ref.current?.contains(event.target)) return
      if (anchor?.contains(event.target)) return
      onClose()
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [anchor, onClose])

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = [
      ...(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? []),
    ]
    const index = items.indexOf(document.activeElement as HTMLElement)
    const next = items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]
    next?.focus()
  }

  return (
    <div
      aria-label={label}
      className='viewer-menu'
      onKeyDown={onKeyDown}
      ref={ref}
      role='menu'
      style={position ?? { left: -9999, top: -9999 }}
    >
      {children}
    </div>
  )
}

function PlusIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='14'
      stroke='currentColor'
      strokeLinecap='round'
      strokeWidth='1.8'
      viewBox='0 0 24 24'
      width='14'
    >
      <path d='M12 5v14M5 12h14' />
    </svg>
  )
}

/** Globe glyph for the browser tab and menu entry. */
export function GlobeGlyph() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='13'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.6'
      viewBox='0 0 24 24'
      width='13'
    >
      <circle cx='12' cy='12' r='9' />
      <path d='M3 12h18' />
      <path d='M12 3c2.5 2.5 4 5.6 4 9s-1.5 6.5-4 9c-2.5-2.5-4-5.6-4-9s1.5-6.5 4-9z' />
    </svg>
  )
}

/** Prompt glyph for terminal tabs and menu entries. */
export function TerminalGlyph() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='13'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.6'
      viewBox='0 0 24 24'
      width='13'
    >
      <polyline points='4 17 10 11 4 5' />
      <line x1='12' x2='20' y1='19' y2='19' />
    </svg>
  )
}

/** Plus/minus glyph for Git diff tabs. */
export function DiffGlyph() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='13'
      stroke='currentColor'
      strokeLinecap='round'
      strokeWidth='1.6'
      viewBox='0 0 24 24'
      width='13'
    >
      <path d='M12 4v8M8 8h8M8 18h8' />
    </svg>
  )
}
