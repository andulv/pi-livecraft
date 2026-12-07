import { defineComponent } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui/genui-lib'
import { z } from 'zod'

const QuestionOption = defineComponent({
  name: 'QuestionOption',
  description:
    'One answer to a Question. recommended marks it and preselects it. A plain string option is shorthand for QuestionOption(text, text).',
  props: z.object({
    value: z.string(),
    label: z.string(),
    description: z.string().optional(),
    recommended: z.boolean().optional(),
  }),
  component: () => null,
})

const Question = defineComponent({
  name: 'Question',
  description:
    'A required question answered by choosing options. multiSelect allows several; allowText adds an "Other" free-text answer.',
  props: z.object({
    name: z.string(),
    question: z.string(),
    options: z.array(z.union([z.string(), QuestionOption.ref])),
    multiSelect: z.boolean().optional(),
    allowText: z.boolean().optional(),
  }),
  component: () => null,
})

/**
 * Stock OpenUI plus Livecraft's own components, schema only (no-op renderers).
 * This is the single source of truth for the renderer, the ask_user_question extension, the agent
 * prompt and the tests; the frontend supplies the React implementations by overriding these names.
 */
export const library = openuiLibrary.extend({
  components: {
    override: [
      // The stock Button plus one Livecraft prop: whether a form may be submitted more than once.
      defineComponent({
        name: 'Button',
        description:
          'Clickable button. allowResubmit: inside a Form, the button may be submitted repeatedly (default false locks it after the first send).',
        props: openuiLibrary.components.Button.props.extend({
          allowResubmit: z.boolean().optional(),
        }),
        component: () => null,
      }),
    ],
    add: [
      defineComponent({
        name: 'DraftPrompt',
        description: 'Append to the local composer without sending.',
        props: z.object({ label: z.string(), prompt: z.string() }),
        component: () => null,
      }),
      defineComponent({
        name: 'ScrollingTextView',
        description: 'Titled scrolling text with a flat reading mode and a perspective crawl mode.',
        props: z.object({ title: z.string(), text: z.string() }),
        component: () => null,
      }),
      QuestionOption,
      Question,
      defineComponent({
        name: 'Questions',
        description:
          'A self-contained form of Question fields with its own submit button (label submitLabel, default "Submit").',
        props: z.object({
          questions: z.array(Question.ref),
          title: z.string().optional(),
          submitLabel: z.string().optional(),
        }),
        component: () => null,
      }),
    ],
  },
})
