import { createContext } from 'react'

/** Host state for a card's submit buttons: how many sends happened, and whether one is cooling down. */
export interface OpenUiSubmitState {
  count: number
  cooling: boolean
  /** Disabled only when the button forbids resubmit and has already sent once. */
  exhausted: (allowResubmit: boolean) => boolean
}

export const OpenUiSubmitContext = createContext<OpenUiSubmitState | null>(null)
