import { useEffect, useState } from 'react'
import type { PlanBundle } from '../../../shared/types.ts'
import { getPlan } from '../../api.ts'
import { FileExplorer } from '../files/FileExplorer.tsx'
import './plans.css'
import { PlanCard } from './PlanCard.tsx'

type PlanState =
  | { kind: 'loading' }
  | { kind: 'folder'; plan: PlanBundle | null }
  | { kind: 'error'; message: string }

/**
 * Panel behind a folder tab: the folder's own file explorer, headed by the plan card when the
 * folder is a catherder plan folder. The plan read happens on activation and whenever the tree
 * is refreshed, so card and listing move together; panels unmount on tab switch, so switching
 * back re-reads.
 */
export function FolderTabPanel({
  workspacePath,
  path,
  onClose,
  onOpenFile,
  onPinFile,
}: {
  workspacePath: string
  path: string
  onClose: () => void
  onOpenFile: (path: string) => void
  onPinFile: (path: string) => void
}) {
  const [planState, setPlanState] = useState<PlanState>({ kind: 'loading' })
  const [reloadToken, setReloadToken] = useState(0)

  useEffect(() => {
    let cancelled = false
    // Keep the previous card on screen while re-reading so a refresh does not flash the panel.
    setPlanState((current) => current.kind === 'folder' ? current : { kind: 'loading' })
    getPlan(workspacePath, path)
      .then((plan) => {
        if (!cancelled) setPlanState({ kind: 'folder', plan })
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setPlanState({
            kind: 'error',
            message: cause instanceof Error ? cause.message : String(cause),
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [workspacePath, path, reloadToken])

  return (
    <div className='folder-tab-panel'>
      {planState.kind === 'loading' && (
        <p className='file-tree-status' role='status'>Reading plan…</p>
      )}
      {planState.kind === 'error' && (
        <p className='file-tree-status error' role='alert'>
          Couldn't read plan: {planState.message}
        </p>
      )}
      {planState.kind === 'folder' && planState.plan && (
        <PlanCard
          onOpenFile={onOpenFile}
          plan={planState.plan}
        />
      )}
      <FileExplorer
        key={`${workspacePath}\0${path}`}
        onOpenFile={onOpenFile}
        onPinFile={onPinFile}
        onRefresh={() => setReloadToken((token) => token + 1)}
        rootPath={path}
        workspacePath={workspacePath}
      />
      <div className='folder-tab-bar'>
        <span className='folder-tab-path' title={path}>{path}</span>
        <button
          aria-label={`Close folder tab ${path}`}
          onClick={onClose}
          title='Close folder tab'
          type='button'
        >
          Close
        </button>
      </div>
    </div>
  )
}
