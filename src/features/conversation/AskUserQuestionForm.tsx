import { useContext, useMemo, useState } from 'react'
import type { AskUserQuestionDetails } from '../../../shared/ask-user-question.ts'
import { PendingQuestionsContext } from './ask-user-question.ts'
import { OpenUiCard } from './Markdown.tsx'
import { OpenUiDraftContext, type OpenUiDraft } from './openui-draft.ts'

/**
 * Renders a waiting `ask_user_question` program inside its tool call through the regular OpenUI
 * card. Submitting answers the tool directly instead of sending a new user message. Livecraft adds an
 * optional comment beside Cancel that travels with either outcome.
 */
export function AskUserQuestionForm({ toolCallId }: { toolCallId: string }) {
  const questions = useContext(PendingQuestionsContext)
  const draft = useContext(OpenUiDraftContext)
  const [comment, setComment] = useState('')
  const pending = questions?.pending.find((question) => question.toolCallId === toolCallId)
  const actions = useMemo<OpenUiDraft | null>(
    () =>
      pending && questions
        ? {
          append: (message) => draft?.append(message),
          send: (message, state) =>
            questions.answer(pending.requestId, {
              status: 'answered',
              message,
              state: state ?? {},
              comment,
            }),
          sendWithoutConfirmation: true,
        }
        : null,
    [comment, draft, pending, questions],
  )
  if (!pending || !questions || !actions) return null
  return (
    <div className='ask-user-question-inline'>
      <OpenUiDraftContext.Provider value={actions}>
        <OpenUiCard fallback={<pre>{pending.ui}</pre>} source={pending.ui} submitEnabled />
      </OpenUiDraftContext.Provider>
      <div className='ask-user-question-inline-actions'>
        <input
          aria-label='Comment for Pi (optional)'
          className='ask-user-question-comment'
          onChange={(event) => setComment(event.target.value)}
          placeholder='Add a comment for Pi (optional)…'
          value={comment}
        />
        <button
          className='conversation-action-button openui-text-button'
          onClick={() => questions.answer(pending.requestId, { status: 'cancelled', comment })}
          type='button'
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

/** The settled form, re-rendered read-only from the answered form state, plus the comment if any. */
export function AskUserQuestionAnswered(
  { details, ui }: { details: AskUserQuestionDetails; ui: string },
) {
  if (details.cancelled && !details.comment) return null
  return (
    <div className='ask-user-question-inline' data-answered='true'>
      {!details.cancelled && details.state && (
        <OpenUiCard
          fallback={<pre>{ui}</pre>}
          initialState={details.state}
          readOnly
          source={ui}
        />
      )}
      {details.comment && (
        <p className='ask-user-question-answered-comment'>
          <span>Comment</span>
          {details.comment}
        </p>
      )}
    </div>
  )
}
