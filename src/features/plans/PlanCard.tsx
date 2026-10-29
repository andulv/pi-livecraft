import type { PlanBundle, PlanTask } from '../../../shared/types.ts'

/**
 * Card for ONE plan folder, shown above that folder's file tree: the plan title as header, the
 * spec's goal as subtext, explicit spec/implementation status rows (including "does not
 * exist"), and the task list with statuses. Tasks with a file link open in the viewer pane.
 */
export function PlanCard({
  plan,
  onOpenFile,
}: {
  plan: PlanBundle
  onOpenFile: (path: string) => void
}) {
  return (
    <section aria-label={plan.title} className='plan-card'>
      <p className='plan-title' title={plan.title}>{plan.title}</p>
      {plan.goal && <p className='plan-goal' title={plan.goal}>{plan.goal}</p>}
      <div className='plan-doc-rows'>
        <DocRow label='Spec' status={plan.spec?.status} exists={plan.spec !== null} />
        <DocRow
          label='Implementation'
          status={plan.implementation?.status}
          exists={plan.implementation !== null}
        />
      </div>
      {plan.tasks.length > 0 && (
        <ul aria-label='Plan tasks' className='plan-tasks'>
          {plan.tasks.map((task, index) => (
            <TaskRow key={`${task.title}-${index}`} onOpenFile={onOpenFile} task={task} />
          ))}
        </ul>
      )}
    </section>
  )
}

function DocRow({
  label,
  status,
  exists,
}: {
  label: string
  status?: string
  exists: boolean
}) {
  return (
    <div className='plan-doc-row'>
      <span className='plan-doc-label'>{label}</span>
      {exists
        ? <span className={`plan-status ${status ?? 'unknown'}`}>{status ?? 'unknown'}</span>
        : <span className='plan-doc-missing'>does not exist</span>}
    </div>
  )
}

function TaskRow({
  task,
  onOpenFile,
}: {
  task: PlanTask
  onOpenFile: (path: string) => void
}) {
  const content = (
    <>
      <span aria-hidden='true' className='plan-task-marker'>
        {task.status === 'completed' || task.status === 'reviewed' || task.status === 'implemented'
          ? '✔'
          : task.status === 'in-progress'
          ? '▶'
          : '◻'}
      </span>
      <span className='plan-task-title' title={task.title}>{task.title}</span>
      {task.status && <span className={`plan-status ${task.status}`}>{task.status}</span>}
    </>
  )
  return (
    <li className='plan-task-row'>
      {task.path
        ? (
          <button onClick={() => onOpenFile(task.path!)} title={`Open ${task.title}`} type='button'>
            {content}
          </button>
        )
        : <div>{content}</div>}
    </li>
  )
}
