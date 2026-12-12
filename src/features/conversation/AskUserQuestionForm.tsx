import { useContext, useMemo, useState } from 'react'
import type {
  AskUserQuestionAnswer,
  AskUserQuestionDetails,
} from '../../../shared/ask-user-question.ts'
import { PendingQuestionsContext, type PendingQuestion } from './ask-user-question.ts'
import { OpenUiCard } from './Markdown.tsx'
import { OpenUiDraftContext, type OpenUiDraft } from './openui-draft.ts'

/**
 * Renders a waiting `ask_user_question` program inside its tool call through the regular OpenUI
 * card. Submitting answers the tool directly instead of sending a new user message. Livecraft adds an
 * optional comment beside Cancel that travels with either outcome. After answering, the card stays as
 * submitted (locked) until the result settles the call, so it never blinks out in between.
 */
export function AskUserQuestionForm({ toolCallId }: { toolCallId: string }) {
  const questions = useContext(PendingQuestionsContext)
  const draft = useContext(OpenUiDraftContext)
  const [comment, setComment] = useState('')
  const [sent, setSent] = useState<{ question: PendingQuestion; cancelled: boolean } | null>(null)
  const pending = questions?.pending.find((question) => question.toolCallId === toolCallId)
  const question = sent?.question ?? pending
  // Answers once: afterwards the card shows what was sent until the call settles.
  const answer = useMemo(
    () =>
      pending && questions && !sent
        ? (value: AskUserQuestionAnswer) => {
          setSent({ question: pending, cancelled: value.status === 'cancelled' })
          questions.answer(pending.requestId, value)
        }
        : null,
    [pending, questions, sent],
  )
  const actions = useMemo<OpenUiDraft | null>(
    () =>
      answer
        ? {
          append: (message) => draft?.append(message),
          send: (message, state) =>
            answer({ status: 'answered', message, state: state ?? {}, comment }),
          sendWithoutConfirmation: true,
        }
        : null,
    [answer, comment, draft],
  )
  if (!question) return null
  return (
    <div className='ask-user-question-inline'>
      <OpenUiDraftContext.Provider value={actions}>
        <OpenUiCard fallback={<pre>{question.ui}</pre>} source={question.ui} submitEnabled />
      </OpenUiDraftContext.Provider>
      <div className='ask-user-question-inline-actions'>
        {sent
          ? (
            <span className='ask-user-question-status' role='status'>
              {sent.cancelled ? 'Cancelling…' : 'Sending answers…'}
            </span>
          )
          : (
            <>
              <input
                aria-label='Comment for Pi (optional)'
                className='ask-user-question-comment'
                onChange={(event) => setComment(event.target.value)}
                placeholder='Add a comment for Pi (optional)…'
                value={comment}
              />
              <button
                className='conversation-action-button openui-text-button'
                disabled={!answer}
                onClick={() => answer?.({ status: 'cancelled', comment })}
                type='button'
              >
                Cancel
              </button>
            </>
          )}
      </div>
    </div>
  )
}

/**
 * The settled call: the form re-rendered read-only from the answered state, then what was sent as
 * the result reports it (the submit label, one `name: value` row per field, and the comment).
 */
export function AskUserQuestionAnswered(
  { details, output, ui }: { details: AskUserQuestionDetails; output: string; ui: string },
) {
  const [label = '', ...lines] = output.split('\n')
  const rows = answerRows(lines)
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
      <section
        aria-label={details.cancelled ? 'Questions cancelled' : 'Answers sent'}
        className='ask-user-question-sent'
        data-cancelled={details.cancelled ? 'true' : undefined}
      >
        <header>
          <strong>{details.cancelled ? 'Cancelled' : 'Answers sent'}</strong>
          {!details.cancelled && label && <span>{label}</span>}
        </header>
        {rows.length > 0 && (
          <dl>
            {rows.map(([name, value], index) => (
              <div key={`${name}-${index}`}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>
    </div>
  )
}

/** Splits `name: value` lines; a line without a name continues the previous value (multi-line text). */
function answerRows(lines: string[]): [string, string][] {
  const rows: [string, string][] = []
  for (const line of lines) {
    const match = /^([^:\n]+): (.*)$/.exec(line)
    if (match) rows.push([match[1], match[2]])
    else if (rows.length > 0) rows[rows.length - 1][1] += `\n${line}`
  }
  return rows
}
