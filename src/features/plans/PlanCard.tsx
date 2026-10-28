import type { PlanBundle } from '../../../shared/types.ts'

/**
 * Status/progress card for ONE plan folder, shown above that folder's file tree. The card is
 * deliberately minimal: identity, status, task progress, and last update — every file is
 * reachable in the tree below, which already carries per-task status.
 */
export function PlanCard({ plan }: { plan: PlanBundle }) {
  const percent = plan.totalTasks === 0
    ? 0
    : Math.round((plan.doneCount / plan.totalTasks) * 100)
  return (
    <section aria-label={plan.title} className='plan-card'>
      <div className='plan-card-head'>
        {plan.status && <span className={`plan-status ${plan.status}`}>{plan.status}</span>}
        {plan.number !== undefined && <b className='plan-number'>Plan {plan.number}</b>}
        <span className='plan-updated'>{formatUpdated(plan.updated)}</span>
      </div>
      <p className='plan-title' title={plan.title}>{plan.title}</p>
      <div className='plan-progress'>
        <span aria-hidden='true' className='plan-progress-bar'>
          <i style={{ width: `${percent}%` }} />
        </span>
        <span className='plan-progress-count'>
          {plan.doneCount}/{plan.totalTasks} tasks
        </span>
      </div>
    </section>
  )
}

function formatUpdated(updated: string | undefined): string {
  if (!updated) return ''
  const date = new Date(updated)
  if (Number.isNaN(date.getTime())) return ''
  const days = Math.floor((Date.now() - date.getTime()) / 86_400_000)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 30) return `${days}d ago`
  return `${Math.round(days / 30)}mo ago`
}
