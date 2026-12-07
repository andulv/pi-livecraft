import { isObject } from './is-object.ts'

export const askUserQuestionProtocol = 'pi-livecraft.ask-user-question'
export const askUserQuestionVersion = 2
/** Title of the `editor` extension UI request that carries the payload. */
export const askUserQuestionTitle = 'Pi Livecraft questionnaire'

/**
 * Sent by the extension as the `editor` prefill. The conversation renders `ui` inside the tool call
 * identified by `toolCallId`; its form submit answers the request with the submitted message text,
 * and cancelling answers it with `cancelled`.
 */
export interface AskUserQuestionRequest {
  protocol: typeof askUserQuestionProtocol
  version: typeof askUserQuestionVersion
  toolCallId: string
  /** An OpenUI program the extension already validated against `shared/openui-library.ts`. */
  ui: string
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
