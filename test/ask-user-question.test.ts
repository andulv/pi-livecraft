import assert from 'node:assert/strict'
import test from 'node:test'
import { checkAskUserQuestionProgram } from '../shared/ask-user-question-program.ts'
import {
  askUserQuestionProtocol,
  askUserQuestionTitle,
  askUserQuestionVersion,
  parseAskUserQuestionRequest,
} from '../shared/ask-user-question.ts'
import { askUserQuestionRequest } from '../src/features/dialogs/dialog-protocol.ts'

const request = {
  protocol: askUserQuestionProtocol,
  version: askUserQuestionVersion,
  toolCallId: 'call_1',
  ui: 'root = Questions([Question("env", "Where?", ["Staging", "Production"])])',
}

test('accepts only the current questionnaire payload', () => {
  assert.deepEqual(parseAskUserQuestionRequest(request), request)
  assert.equal(parseAskUserQuestionRequest({ ...request, version: 1 }), null)
  assert.equal(parseAskUserQuestionRequest({ ...request, protocol: 'other' }), null)
  assert.equal(parseAskUserQuestionRequest({ ...request, toolCallId: '' }), null)
  assert.equal(parseAskUserQuestionRequest({ ...request, ui: ' ' }), null)
  assert.equal(parseAskUserQuestionRequest({ ...request, questions: [], ui: undefined }), null)
})

test('recognizes the questionnaire editor request that carries the payload', () => {
  const editor = { method: 'editor', title: askUserQuestionTitle, prefill: JSON.stringify(request) }
  assert.deepEqual(askUserQuestionRequest(editor), request)
  assert.equal(askUserQuestionRequest({ ...editor, title: 'Edit' }), null)
  assert.equal(askUserQuestionRequest({ ...editor, method: 'input' }), null)
  assert.equal(askUserQuestionRequest({ ...editor, prefill: '{' }), null)
})

test('accepts Questions sets and full forms', async () => {
  for (
    const ui of [
      request.ui,
      `root = Questions([
  Question("scope", "Which areas?", [QuestionOption("ui", "Conversation", "Tool cards", true), "Extension"], true),
  Question("checks", "How much should I verify?", ["Focused", "Full"], false, true)
], "Refactor setup", "Start")`,
      'root = Form("go", Buttons([Button("Approve", null, "primary")]), [FormControl("Note", Input("note"))])',
      'root = Form("go", Buttons([Button("Run", null, "primary")]), [Question("env", "Where?", ["A", "B"])])',
    ]
  ) assert.deepEqual(await checkAskUserQuestionProgram(ui), [], ui)
})

test('reports why a program cannot ask anything', async () => {
  const invalidOption = await checkAskUserQuestionProgram(
    'root = Questions([Question("x", "Q?", [QuestionOption("a")])])',
  )
  assert.ok(invalidOption.some((problem) => problem.includes('QuestionOption(value*: string')))

  assert.match(
    (await checkAskUserQuestionProgram('root = Stack([TextContent("Hi")])')).join('\n'),
    /Nothing can be submitted/,
  )
  assert.match(
    (await checkAskUserQuestionProgram(
      'root = Stack([Question("x", "Q?", ["A", "B"]), Questions([])])',
    ))
      .join('\n'),
    /must be inside Questions/,
  )
  assert.match((await checkAskUserQuestionProgram('not a program')).join('\n'), /no `root`/)
  assert.match(
    (await checkAskUserQuestionProgram('root = Questions([missing])')).join('\n'),
    /Undefined references: missing/,
  )
})
