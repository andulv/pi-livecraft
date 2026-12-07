import {
  askUserQuestionTitle,
  parseAskUserQuestionRequest,
  type AskUserQuestionRequest,
} from '../../../shared/ask-user-question.ts'
import type { JsonObject, SessionSummary } from '../../../shared/types.ts'

export interface UiDialog {
  sessionId: string
  request: JsonObject
}

/** Hides a dialog that belongs to a different active session. */
export function visibleDialogForSession(
  dialog: UiDialog | null,
  sessionId: string,
): UiDialog | null {
  return dialog?.sessionId === sessionId ? dialog : null
}

/** Returns the first blocking dialog owned by the selected session; questionnaires render inline. */
export function pendingDialogForSession(
  sessions: readonly SessionSummary[],
  sessionId: string,
): UiDialog | null {
  const session = sessions.find(({ id }) => id === sessionId)
  const request = session?.pendingUi.find((candidate) =>
    isBlockingDialog(candidate) && !isAgentSelector(candidate)
    && !isAskUserQuestionDialog(candidate)
  )
  return request ? { sessionId, request } : null
}

/** The questionnaire carried by an `ask_user_question` editor request; it renders in its tool call. */
export function askUserQuestionRequest(value: JsonObject): AskUserQuestionRequest | null {
  if (value.method !== 'editor' || value.title !== askUserQuestionTitle) return null
  return typeof value.prefill === 'string'
    ? parseAskUserQuestionRequest(safeJsonParse(value.prefill))
    : null
}

export function isAskUserQuestionDialog(value: JsonObject): boolean {
  return askUserQuestionRequest(value) !== null
}

export function isAgentSelector(
  value: JsonObject,
): value is JsonObject & { id: string; options: unknown[] } {
  return value.method === 'select'
    && value.title === 'Select an agent'
    && typeof value.id === 'string'
    && Array.isArray(value.options)
}

export function isBlockingDialog(value: JsonObject): boolean {
  return value.method === 'select' || value.method === 'confirm' || value.method === 'input'
    || value.method === 'editor'
}

function safeJsonParse(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}
