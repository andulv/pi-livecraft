import { createContext } from 'react'

/** A waiting `ask_user_question` call: its extension UI request and the program to render. */
export interface PendingQuestion {
  requestId: string
  toolCallId: string
  ui: string
}

export interface PendingQuestions {
  pending: readonly PendingQuestion[]
  /** Answers the request with the submitted message, or cancels it when `message` is null. */
  answer: (requestId: string, message: string | null) => void
}

/** Only the selected, writable conversation can answer its waiting questions. */
export const PendingQuestionsContext = createContext<PendingQuestions | null>(null)

/** Wraps a program in an `openui` fence longer than any backtick run inside it. */
export function openUiFence(ui: string): string {
  const longest = Math.max(2, ...[...ui.matchAll(/`+/g)].map((match) => match[0].length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}openui\n${ui}\n${fence}`
}
