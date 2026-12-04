import { createContext } from 'react'

export interface OpenUiDraft {
  /** Stage text in the composer for the reader to edit; never sends. */
  append: (message: string) => void
  /** Send now, exactly as if the reader pressed Send. Reserved for a form's submit buttons. */
  send: (message: string) => void
}

/** Only the selected, writable conversation can act on generated controls. */
export const OpenUiDraftContext = createContext<OpenUiDraft | null>(null)
