import { useContext, useMemo } from 'react'
import { openUiFence, PendingQuestionsContext } from './ask-user-question.ts'
import { Markdown } from './Markdown.tsx'
import { OpenUiDraftContext, type OpenUiDraft } from './openui-draft.ts'

/**
 * Renders a waiting `ask_user_question` program inside its tool call through the regular OpenUI
 * card. Submitting answers the tool directly instead of sending a new user message.
 */
export function AskUserQuestionForm({ toolCallId }: { toolCallId: string }) {
  const questions = useContext(PendingQuestionsContext)
  const draft = useContext(OpenUiDraftContext)
  const pending = questions?.pending.find((question) => question.toolCallId === toolCallId)
  const actions = useMemo<OpenUiDraft | null>(
    () =>
      pending && questions
        ? {
          append: (message) => draft?.append(message),
          send: (message) => questions.answer(pending.requestId, message),
          sendWithoutConfirmation: true,
        }
        : null,
    [draft, pending, questions],
  )
  if (!pending || !questions || !actions) return null
  return (
    <div className='ask-user-question-inline'>
      <OpenUiDraftContext.Provider value={actions}>
        <Markdown renderOpenUi submitOpenUi>{openUiFence(pending.ui)}</Markdown>
      </OpenUiDraftContext.Provider>
      <div className='ask-user-question-inline-actions'>
        <button
          className='conversation-action-button openui-text-button'
          onClick={() => questions.answer(pending.requestId, null)}
          type='button'
        >
          Cancel
        </button>
      </div>
    </div>
  )
}
