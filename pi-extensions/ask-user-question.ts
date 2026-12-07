import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import {
  askUserQuestionProtocol,
  askUserQuestionTitle,
  askUserQuestionVersion,
  parseAskUserQuestionAnswer,
  type AskUserQuestionDetails,
  type AskUserQuestionRequest,
} from '../shared/ask-user-question.ts'
import { checkAskUserQuestionProgram } from '../shared/ask-user-question-program.ts'

/**
 * Set once this module instance has registered the tool. Tool registration is
 * process-scoped and survives session switches, while `session_start` re-fires
 * for every new, forked, or resumed session in the same process; without this
 * flag the duplicate check below would flag our own registration. `/reload`
 * and process restarts re-evaluate this module and reset the flag.
 */
let registeredInThisProcess = false

const uiDescription = [
  'An OpenUI program. Questions: root = Questions([...], title?, submitLabel?) with',
  'Question(name, question, options, multiSelect?, allowText?).',
  'Options are strings, or QuestionOption(value, label, description?, recommended?) when an option needs a description or recommendation.',
  'Every question is required; allowText adds an "Other" free-text answer.',
  'Example: root = Questions([Question("env", "Where should it run first?", ["Staging", "Production"])])',
  'Example: root = Questions([Question("scope", "Which areas?", [QuestionOption("ui", "Conversation", "Tool cards", true), "Extension"], true), Question("checks", "How much should I verify?", ["Focused", "Full"])], "Refactor setup")',
  'For context, other controls or custom outcomes (e.g. Approve/Reject), write a full OpenUI Form with a submit Button instead; read the livecraft-openui skill first.',
]
  .join('\n')

export default function registerAskUserQuestion(pi: ExtensionAPI): void {
  // Register after extension loading so a same-named auto-discovered tool does not trigger Pi's fatal load diagnostic.
  pi.on('session_start', (_event, ctx) => registerAskUserQuestionTool(pi, ctx))
}

function registerAskUserQuestionTool(pi: ExtensionAPI, ctx: ExtensionContext): void {
  if (registeredInThisProcess) return
  if (pi.getAllTools().some((tool) => tool.name === 'ask_user_question')) {
    ctx.ui.notify(
      'The ask_user_question tool is already registered in Pi. Pi Livecraft will not replace it; its inline questions are unavailable while that tool remains registered.',
      'error',
    )
    return
  }

  registeredInThisProcess = true
  pi.registerTool({
    name: 'ask_user_question',
    label: 'Ask User Question',
    description: [
      'Ask the user questions and wait for the answers, rendered inline in Livecraft.',
      'The result is the submit button label followed by one "name: value" line per answered field.',
      'Livecraft adds Cancel and an optional comment field, returned as a final "comment:" line; never add either yourself.',
      'An invalid program is not shown; the error lists the problems so you can correct it.',
    ]
      .join(' '),
    promptSnippet: 'Ask the user questions and wait for the answers.',
    promptGuidelines: [
      'Use ask_user_question when a decision needs user input before you continue; group related questions in one call.',
    ],
    parameters: Type.Object({ ui: Type.String({ description: uiDescription }) }),
    async execute(toolCallId, params, _signal, _onUpdate, ctx) {
      if (ctx.mode !== 'rpc')
        throw new Error('ask_user_question needs the Livecraft interface; ask in chat instead.')
      const problems = await checkAskUserQuestionProgram(params.ui)
      if (problems.length > 0)
        throw new Error(
          [
            'The questions were not shown. Fix these problems and call ask_user_question again:',
            ...problems.map((problem) => `- ${problem}`),
          ]
            .join('\n'),
        )

      const request: AskUserQuestionRequest = {
        protocol: askUserQuestionProtocol,
        version: askUserQuestionVersion,
        toolCallId,
        ui: params.ui,
      }
      // A dismissed request resolves undefined, which reads as cancelled.
      const answer = parseAskUserQuestionAnswer(
        parseJson(await ctx.ui.editor(askUserQuestionTitle, JSON.stringify(request))),
      ) ?? { status: 'cancelled' }
      const comment = answer.comment ? [`comment: ${answer.comment}`] : []
      const text = answer.status === 'answered'
        ? [answer.message, ...comment].join('\n')
        : ['The user cancelled the questions.', ...comment].join('\n')
      const details: AskUserQuestionDetails = answer.status === 'answered'
        ? {
          cancelled: false,
          state: answer.state,
          ...(answer.comment ? { comment: answer.comment } : {}),
        }
        : { cancelled: true, ...(answer.comment ? { comment: answer.comment } : {}) }
      return { content: [{ type: 'text' as const, text }], details }
    },
  })
}

function parseJson(value: string | undefined): unknown {
  if (!value) return null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}
