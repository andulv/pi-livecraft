import consultant from './consultant.ts'
import repoExplore from './repo-explore.ts'
import webResearch from './web-research.ts'

export const subagents = [consultant, repoExplore, webResearch] as const
