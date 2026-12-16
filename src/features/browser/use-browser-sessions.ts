import { useEffect, useState } from 'react'
import { getBrowserSessions } from '../../api.ts'
import type { BrowserSessionInfo } from '../../../shared/types.ts'
import { browserDiscoveryCadence, sameBrowserInventory } from './browser-inventory.ts'
import { useDocumentVisible } from './use-document-visible.ts'

interface Inventory {
  workspacePath: string
  data?: BrowserSessionInfo[]
  error?: string
  checkedId?: string
  confirmedId?: string
}

/** A live viewer learns about closure from its socket. The list and open picker still
 * discover CLI sessions, but unchanged snapshots back off to the unviewed-tab cadence. */
export function useBrowserSessions(
  workspacePath: string,
  { provisional, selectedId, paused = false }: {
    provisional?: BrowserSessionInfo
    selectedId?: string
    paused?: boolean
  } = {},
) {
  const visible = useDocumentVisible()
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<Inventory>({ workspacePath })
  const current = state.workspacePath === workspacePath ? state : undefined
  // Finish confirming a just-created browser even if the socket wins the race.
  const confirming = provisional !== undefined && current?.confirmedId !== provisional.id
  const data = current?.data
  const listed = data?.some(entry => entry.id === selectedId)
  const suspended = paused && listed && !confirming

  useEffect(() => {
    if (!visible || suspended) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const nextDelay = browserDiscoveryCadence(selectedId)
    const load = async (): Promise<void> => {
      let sample: BrowserSessionInfo[] | undefined
      try {
        const data = await getBrowserSessions(workspacePath, 'browser:list')
        if (!active) return
        sample = data
        setState(previous => {
          const sameWorkspace = previous.workspacePath === workspacePath
          if (
            sameWorkspace && previous.checkedId === selectedId && previous.error === undefined
            && sameBrowserInventory(previous.data, data)
          ) return previous
          const confirmed = data.some(entry => entry.id === selectedId)
            || (sameWorkspace && previous.confirmedId === selectedId)
          return {
            workspacePath,
            data,
            checkedId: selectedId,
            confirmedId: confirmed ? selectedId : undefined,
          }
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (active)
          setState(previous =>
            previous.workspacePath !== workspacePath
              ? { workspacePath, error: message }
              : previous.error === message
              ? previous
              : { ...previous, error: message }
          )
      } finally {
        if (active) timer = setTimeout(() => void load(), nextDelay(sample))
      }
    }
    void load()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [workspacePath, selectedId, suspended, visible, revision])

  const refresh = (closedId?: string): void => {
    if (closedId) {
      setState(previous =>
        previous.workspacePath !== workspacePath ? previous : {
          ...previous,
          data: previous.data?.filter(session => session.id !== closedId),
          checkedId: selectedId,
          confirmedId: closedId === selectedId ? closedId : previous.confirmedId,
        }
      )
    }
    setRevision(value => value + 1)
  }

  // The picker or sidebar may have selected a browser added while this reader was paused.
  // Only a sample checked for this selection may reject it. A provisional browser must
  // not reappear as a ghost after discovery has confirmed it and it later closes.
  const sessions = confirming && data && !listed
    ? [...data, provisional]
    : selectedId && !listed && current?.checkedId !== selectedId
    ? undefined
    : data
  return { sessions, error: current?.error, refresh }
}
