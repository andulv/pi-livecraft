import { createContext } from 'react'

/** Only the selected, writable conversation can offer an editable follow-up draft. */
export const OpenUiDraftContext = createContext<((prompt: string) => void) | null>(null)
