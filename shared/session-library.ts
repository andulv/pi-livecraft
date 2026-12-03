import type { ConversationMessage } from './types.ts'
export interface LibrarySession {
  key: string
  cwd: string
  name: string
  /** Session header time, or the earliest message timestamp observed in metadata fallback. */
  startedAt: number
  /** Latest saved message time, falling back to the header or file mtime. */
  updatedAt: number
  child?: string
}
export interface LibraryCatalog {
  sessions: LibrarySession[]
  skipped: number
}
export interface LibraryResults {
  hits: { key: string; excerpt?: string }[]
  total: number
  searched: number
  matched: number
}
export type LibraryRequest = { op: 'catalog' } | { op: 'read'; key: string } | {
  op: 'search'
  text: string
  folder: string | null
  page: number
}
export interface LibraryResponses {
  catalog: LibraryCatalog
  read: ConversationMessage[]
  search: LibraryResults
}
