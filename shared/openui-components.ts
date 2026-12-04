import { z } from 'zod'

/**
 * The two Livecraft components and the one stock prop Livecraft adds, as plain schemas.
 * Shared by the frontend library (`openui-library.ts`) and the Pi extension that generates the
 * model-facing component reference, so the prompt and the renderer cannot drift apart.
 */
export const livecraftComponentDefinitions = [
  {
    name: 'DraftPrompt',
    description:
      'Append a prompt to the local composer without sending. Use for a follow-up the reader should review first.',
    props: z.object({ label: z.string(), prompt: z.string() }),
  },
  {
    name: 'ScrollingTextView',
    description:
      'Titled scrolling text with a flat reading mode and a perspective crawl mode. Use for a summary, scene, log excerpt or announcement.',
    props: z.object({ title: z.string(), text: z.string() }),
  },
] as const

/** `allowResubmit` extends the stock Button: inside a Form, may the reader submit more than once? */
export const allowResubmitDefinition = {
  name: 'allowResubmit',
  type: 'boolean',
  optional: true,
  description:
    'Inside a Form: when true the button re-enables one second after each send and shows a send counter; when false (default) it locks after the first send.',
} as const
