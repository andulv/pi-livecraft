import { useMemo, useState, type CSSProperties } from 'react'
import type { ProjectDetails } from '../../../shared/types.ts'
import { ProjectPicker, type ProjectPickerMode } from './ProjectPicker.tsx'
import type { Project } from './projects.ts'
import { projectPageUrl } from './project-url.ts'

interface ProjectHomeProps {
  activity: Record<string, number>
  details: Record<string, ProjectDetails>
  projects: Project[]
  isDiscovering: boolean
  unavailableProjectIds: ReadonlySet<string>
  onAdd: (project: ProjectDetails) => Project
  onOpen: (project: Project) => void
  onRemove: (projectId: string) => void
}

/** Entry screen for opening, registering, or creating a local project. */
export function ProjectHome({
  activity,
  details,
  projects,
  isDiscovering,
  unavailableProjectIds,
  onAdd,
  onOpen,
  onRemove,
}: ProjectHomeProps) {
  const [pickerMode, setPickerMode] = useState<ProjectPickerMode | null>(null)
  const orderedProjects = useMemo(
    () => [...projects].sort((left, right) => (activity[right.id] ?? 0) - (activity[left.id] ?? 0)),
    [activity, projects],
  )

  return (
    <main className='project-home'>
      <header className='project-home-header'>
        <div className='project-home-brand'>
          <span className='brand-mark'>π</span>
          <div>
            <strong>Pi Livecraft</strong>
            <span>
              {projects.length > 0 ? 'Choose a project to continue' : 'Add a project to begin'}
            </span>
          </div>
        </div>
        <div className='project-home-actions'>
          <a className='project-home-action library-link' href='/sessions'>Session library</a>
          <button
            className='project-home-action'
            onClick={() => setPickerMode('add')}
            type='button'
          >
            Add folder
          </button>
          <button
            className='project-home-action primary'
            onClick={() => setPickerMode('create')}
            type='button'
          >
            ＋ New project
          </button>
        </div>
      </header>
      {projects.length > 0
        ? (
          <section aria-label='Registered projects' className='project-card-grid'>
            {orderedProjects.map((project) => {
              const unavailable = unavailableProjectIds.has(project.id)
              const checking = isDiscovering && !details[project.id]
              const workspaceCount = details[project.id]?.workspaces.length
              return (
                <article
                  className={`project-card${unavailable ? ' unavailable' : ''}`}
                  key={project.id}
                  style={{ '--project-color': project.color } as CSSProperties}
                >
                  <a
                    className='project-card-open'
                    href={projectPageUrl(project.id, project.name)}
                  >
                    <span className='project-card-name'>{project.name}</span>
                    <span className='project-card-path'>{project.root}</span>
                    <span className='project-card-meta'>
                      {checking
                        ? 'Checking project…'
                        : unavailable
                        ? project.kind === 'folder'
                          ? 'Folder unavailable'
                          : 'Repository unavailable'
                        : project.kind === 'folder'
                        ? 'Local folder'
                        : `${workspaceCount ?? 1} workspace${
                          (workspaceCount ?? 1) === 1 ? '' : 's'
                        }`}
                    </span>
                  </a>
                  <button
                    aria-label={`Remove ${project.name}`}
                    className='project-card-remove'
                    onClick={() => onRemove(project.id)}
                    type='button'
                  >
                    Remove
                  </button>
                </article>
              )
            })}
          </section>
        )
        : (
          <section className='project-home-empty'>
            <strong>No projects registered</strong>
            <p>Add an existing folder or create a new project to get started.</p>
          </section>
        )}

      {pickerMode && (
        <ProjectPicker
          mode={pickerMode}
          onClose={() => setPickerMode(null)}
          onSelect={(details) => {
            setPickerMode(null)
            onOpen(onAdd(details))
          }}
        />
      )}
    </main>
  )
}
