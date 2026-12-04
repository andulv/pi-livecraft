import assert from 'node:assert/strict'
import test from 'node:test'
import type { ActionEvent } from '@openuidev/react-lang'
import { messageFromAction, retryMessage } from '../src/features/conversation/openui-action.ts'

const action = (event: Partial<ActionEvent>): ActionEvent => ({
  type: 'continue_conversation',
  params: {},
  humanFriendlyMessage: '',
  ...event,
})

test('a form submit becomes the user message, leading with the label and listing every field value', () => {
  const draft = messageFromAction(
    action({
      humanFriendlyMessage: 'Create issue',
      formName: 'issue',
      formState: {
        issue: {
          title: { value: 'Login fails', componentType: 'Input' },
          priority: { value: 'high', componentType: 'Select' },
          tags: { value: ['auth', 'urgent'], componentType: 'Chips' },
          assign: { value: true, componentType: 'CheckBoxGroup' },
          empty: { value: undefined, componentType: 'Input' },
        },
      },
    }),
  )
  assert.equal(
    draft,
    'Create issue\ntitle: Login fails\npriority: high\ntags: auth, urgent\nassign: true\nempty: ',
  )
})

test('a bare button outside a form carries just its label, never store bookkeeping', () => {
  // Without a Form the renderer passes the whole store, including $state and componentType keys.
  assert.equal(
    messageFromAction(
      action({
        humanFriendlyMessage: 'Use this approach',
        formState: { value: 'fixed', componentType: 'RadioGroup', $x: 1 },
      }),
    ),
    'Use this approach',
  )
  assert.equal(messageFromAction(action({ humanFriendlyMessage: 'Re-run tests' })), 'Re-run tests')
  assert.equal(messageFromAction(action({ formState: {} })), 'Continue')
})

test('malformed form state never throws', () => {
  assert.equal(
    messageFromAction(action({ formName: 'f', formState: { f: 'not-an-object' as never } })),
    'Continue',
  )
})

test('retry stages a correction request with every error and the original program', () => {
  const message = retryMessage(
    [
      {
        source: 'parser',
        code: 'missing-required',
        message: 'missing "/label"',
        component: 'SelectItem',
        statementId: 'pop',
      },
      {
        source: 'parser',
        code: 'type-mismatch',
        message: 'expects number',
        component: 'TextArea',
        statementId: 'topicInput',
      },
    ],
    'root = Stack([pop])\npop = SelectItem("Pop")',
  )
  assert.match(message, /^The generated UI dropped some statements\./)
  assert.match(message, /- SelectItem "pop": missing "\/label"/)
  assert.match(message, /- TextArea "topicInput": expects number/)
  assert.ok(message.endsWith('```openui\nroot = Stack([pop])\npop = SelectItem("Pop")\n```'))
})
