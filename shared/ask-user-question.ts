import { isObject } from './is-object.ts'

export const askUserQuestionProtocol = 'pi-livecraft.ask-user-question'
export const askUserQuestionVersion = 2
/** Title of the `editor` extension UI request that carries the payload. */
export const askUserQuestionTitle = 'Pi Livecraft questionnaire'

/**
 * Sent by the extension as the `editor` prefill. The conversation renders `ui` inside the tool call
 * identified by `toolCallId`; the conversation answers with a JSON `AskUserQuestionAnswer`.
 */
export interface AskUserQuestionRequest {
  protocol: typeof askUserQuestionProtocol
  version: typeof askUserQuestionVersion
  toolCallId: string
  /** An OpenUI program the extension already validated against `shared/openui-library.ts`. */
  ui: string
}

/**
 * The editor response, as JSON. `message` is the submitted form message the model receives; `state`
 * is the OpenUI form state that re-renders the answered form. `comment` is the optional free comment
 * Livecraft adds beside every questionnaire, sent with either outcome.
 */
export type AskUserQuestionAnswer =
  | { status: 'answered'; message: string; state: Record<string, unknown>; comment?: string }
  | { status: 'cancelled'; comment?: string }

/** The tool result details: enough to show the answered form read-only after the call settles. */
export interface AskUserQuestionDetails {
  cancelled: boolean
  state?: Record<string, unknown>
  comment?: string
}

/** Validates the protocol, version and fields; anything else is not a Livecraft questionnaire. */
export function parseAskUserQuestionRequest(value: unknown): AskUserQuestionRequest | null {
  if (
    !isObject(value) || value.protocol !== askUserQuestionProtocol
    || value.version !== askUserQuestionVersion
    || typeof value.toolCallId !== 'string' || !value.toolCallId
    || typeof value.ui !== 'string' || !value.ui.trim()
  ) return null
  return {
    protocol: askUserQuestionProtocol,
    version: askUserQuestionVersion,
    toolCallId: value.toolCallId,
    ui: value.ui,
  }
}

export function parseAskUserQuestionAnswer(value: unknown): AskUserQuestionAnswer | null {
  if (!isObject(value)) return null
  if (value.comment !== undefined && typeof value.comment !== 'string') return null
  const comment = typeof value.comment === 'string' && value.comment.trim()
    ? { comment: value.comment.trim() }
    : {}
  if (value.status === 'cancelled') return { status: 'cancelled', ...comment }
  if (
    value.status !== 'answered' || typeof value.message !== 'string' || !value.message.trim()
    || !isObject(value.state)
  ) return null
  return { status: 'answered', message: value.message, state: value.state, ...comment }
}

export function parseAskUserQuestionDetails(value: unknown): AskUserQuestionDetails | null {
  if (!isObject(value) || typeof value.cancelled !== 'boolean') return null
  return {
    cancelled: value.cancelled,
    ...(isObject(value.state) ? { state: value.state } : {}),
    ...(typeof value.comment === 'string' && value.comment ? { comment: value.comment } : {}),
  }
}
