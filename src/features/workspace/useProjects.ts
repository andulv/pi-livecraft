import { useCallback, useEffect, useState } from 'react'
import type { ProjectDetails } from '../../../shared/types.ts'
import { getProjectDetails, listWorkspaceActivity } from '../../api.ts'
import { projectFromDetails, readProjects, writeProjects, type Project } from './projects.ts'

/** Owns the browser's project registry independently from any open Livecraft project view. */
export function useProjects() {
  const [projects, setProjects] = useState<Project[]>(readProjects)
  const [isDiscovering, setIsDiscovering] = useState(() => projects.length > 0)
  const [projectActivity, setProjectActivity] = useState<Record<string, number>>({})
  const [projectDetails, setProjectDetails] = useState<Record<string, ProjectDetails>>({})
  const [unavailableProjectIds, setUnavailableProjectIds] = useState<ReadonlySet<string>>(new Set())

  useEffect(() => writeProjects(projects), [projects])

  const refreshProjects = useCallback(async (): Promise<void> => {
    const results = await Promise.all(projects.map(async (project) => {
      try {
        const details = await getProjectDetails(project.root, 'projects:discovery', project.kind)
        // Ordering projects needs only each worktree's newest session file, which the activity
        // endpoint answers from modification times in one batch. Listing recent sessions instead
        // read and parsed session content in every worktree on every page load and hot update.
        const activity = await listWorkspaceActivity(
          details.workspaces.map(({ path }) => path),
          'projects:activity',
        )
          .then(
            (rows) => rows.reduce((latest, row) => Math.max(latest, row.lastActivityAt), 0),
            () => 0,
          )
        return { project, details, activity }
      } catch {
        return { project, details: null, activity: 0 }
      }
    }))
    setProjectDetails(Object.fromEntries(
      results.flatMap(({ project, details }) => details ? [[project.id, details]] : []),
    ))
    setProjectActivity(Object.fromEntries(
      results.map(({ project, activity }) => [project.id, activity]),
    ))
    setUnavailableProjectIds(
      new Set(
        results.flatMap(({ project, details }) => details ? [] : [project.id]),
      ),
    )
    setIsDiscovering(false)
  }, [projects])

  const addProject = useCallback((details: ProjectDetails): Project => {
    const project = projectFromDetails(details, projects)
    setProjects((current) => [project, ...current.filter(({ root }) => root !== project.root)])
    setProjectActivity((current) => ({ ...current, [project.id]: 0 }))
    setProjectDetails((current) => ({ ...current, [project.id]: details }))
    setUnavailableProjectIds((current) => {
      const next = new Set(current)
      next.delete(project.id)
      return next
    })
    return project
  }, [projects])

  const removeProject = useCallback((projectId: string): void => {
    setProjects((current) => current.filter(({ id }) => id !== projectId))
    setProjectActivity((current) => {
      const { [projectId]: _removed, ...rest } = current
      return rest
    })
    setProjectDetails((current) => {
      const { [projectId]: _removed, ...rest } = current
      return rest
    })
  }, [])

  return {
    addProject,
    isDiscovering,
    projectActivity,
    projectDetails,
    projects,
    refreshProjects,
    removeProject,
    unavailableProjectIds,
  }
}
