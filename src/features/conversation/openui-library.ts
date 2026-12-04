import { defineComponent } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui/genui-lib'
import { z } from 'zod'

/**
 * Stock OpenUI plus Livecraft's own components, schema only (no-op renderers).
 * This is the single source of truth for the parser, the agent prompt and the tests;
 * OpenUiComponents.tsx supplies the React implementations by overriding these names.
 */
export const library = openuiLibrary.extend({
  components: {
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
    ],
  },
})
