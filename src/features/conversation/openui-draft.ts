import { createContext } from 'react'

export interface OpenUiDraft {
  /** Stage text in the composer for the reader to edit; never sends. */
  append: (message: string) => void
  /**
   * Send now, exactly as if the reader pressed Send. Reserved for a form's submit buttons. `state` is
   * the raw OpenUI form state behind the message; only an `ask_user_question` answer keeps it.
   */
  send: (message: string, state?: Record<string, unknown>) => void
  /**
   * Deliver a form's submit straight to `send`, skipping the "send as your next message" confirmation.
   * Set where submitting answers a waiting tool instead of starting a new turn.
   */
  sendWithoutConfirmation?: boolean
}

/** Only the selected, writable conversation can act on generated controls. */
export const OpenUiDraftContext = createContext<OpenUiDraft | null>(null)
