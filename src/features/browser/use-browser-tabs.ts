import { useEffect, useRef, useState } from 'react'
import { getBrowserTabs, type RequestCause } from '../../api.ts'
import type { BrowserTabInfo } from '../../../shared/types.ts'
import { sameBrowserInventory } from './browser-inventory.ts'
import { useDocumentVisible } from './use-document-visible.ts'

/** Inventory reads never start capture; backend tab samples share concurrent work.
 *  A null interval preserves the selection while its socket observes the page. */
export function useBrowserTabs(
  workspacePath: string,
  browserId: string,
  cause: RequestCause,
  revision = 0,
  intervalMs: number | null = 3_000,
) {
  const visible = useDocumentVisible()
  const key = `${workspacePath}\0${browserId}`
  const [state, setState] = useState<{ key: string; tabs?: BrowserTabInfo[]; error?: string }>({
    key,
  })

  // A list started before a successful close must not put that row back.
  const changes = useRef(0)
  const removeTab = (id: string): void => {
    changes.current++
    setState(previous =>
      previous.key !== key ? previous : {
        ...previous,
        tabs: previous.tabs?.filter(tab => tab.id !== id),
      }
    )
  }

  useEffect(() => {
    if (!visible || intervalMs === null) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async (): Promise<void> => {
      const version = changes.current
      try {
        const tabs = await getBrowserTabs(workspacePath, browserId, cause)
        if (active && changes.current === version)
          setState(previous =>
            previous.key === key && previous.error === undefined
              && sameBrowserInventory(previous.tabs, tabs)
              ? previous
              : { key, tabs }
          )
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (active)
          setState(previous =>
            previous.key === key && previous.error === message
              ? previous
              : { key, tabs: previous.key === key ? previous.tabs : undefined, error: message }
          )
      } finally {
        if (active) timer = setTimeout(() => void load(), intervalMs)
      }
    }
    void load()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [workspacePath, browserId, cause, key, visible, revision, intervalMs])

  return { ...(state.key === key ? state : { key }), removeTab }
}
