import { defineComponent } from '@openuidev/react-lang'
import { z } from 'zod'
import { openuiLibrary } from '@openuidev/react-ui/genui-lib'
import { livecraftComponentDefinitions } from '../../../shared/openui-components.ts'

/**
 * Stock OpenUI plus Livecraft's own components, schema only (no-op renderers).
 * This is the single source of truth for the parser, the agent prompt and the tests;
 * OpenUiComponents.tsx supplies the React implementations by overriding these names.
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
      ...livecraftComponentDefinitions.map((definition) =>
        defineComponent({
          name: definition.name,
          description: definition.description,
          props: definition.props,
          component: () => null,
        })
      ),
    ],
  },
})
