import { createContext } from 'react'
import type { AskUserQuestionAnswer } from '../../../shared/ask-user-question.ts'

/** A waiting `ask_user_question` call: its extension UI request and the program to render. */
export interface PendingQuestion {
  requestId: string
  toolCallId: string
  ui: string
}

export interface PendingQuestions {
  pending: readonly PendingQuestion[]
  /** Answers the request; Pi resolves the waiting tool with it. */
  answer: (requestId: string, answer: AskUserQuestionAnswer) => void
}

/** Only the selected, writable conversation can answer its waiting questions. */
export const PendingQuestionsContext = createContext<PendingQuestions | null>(null)
