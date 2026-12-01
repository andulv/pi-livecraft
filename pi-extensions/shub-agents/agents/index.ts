import browser from './browser.ts'
import consultant from './consultant.ts'
import repoExplore from './repo-explore.ts'
import webResearch from './web-research.ts'

export const subagents = [browser, consultant, repoExplore, webResearch] as const
