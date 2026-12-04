import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { openuiLibrary, openuiPromptOptions } from '@openuidev/react-ui/genui-lib'
import {
  allowResubmitDefinition,
  livecraftComponentDefinitions,
} from '../shared/openui-components.ts'

/**
 * Supplies the model-facing OpenUI component reference as an on-demand skill, generated from the
 * installed stock library at session start. Nothing is checked in and nothing is built: the
 * signatures always match the library the frontend renders with. Pi loads only the short
 * description until the model opens the skill, so the idle cost stays tiny.
 */

const SKILL_NAME = 'livecraft-openui-components'
const SKILL_DESCRIPTION =
  'Reference of every OpenUI component the Livecraft chat can render, with exact positional signatures. Load when composing an openui fence and unsure of an argument order, or when a previous program dropped statements.'

/** Components whose Zod schema requires fields the generated prompt lists as optional, with those fields. */
export function hiddenRequiredFields(): { name: string; fields: string[] }[] {
  const prompt = openuiLibrary.prompt(openuiPromptOptions)
  const result: { name: string; fields: string[] }[] = []
  for (const [name, component] of Object.entries(openuiLibrary.components)) {
    const shape = component.props?.shape
    if (!shape) continue
    const line = prompt.split('\n').find((candidate) => candidate.startsWith(`${name}(`))
    if (!line) continue
    const signature = line.slice(0, line.indexOf(')'))
    const required = Object
      .entries(shape)
      .filter(([, schema]) => (schema._zod?.def ?? schema._def).type !== 'optional')
      .map(([key]) => key)
      // Only report fields the prompt shows as optional (`key?:`); genuinely required ones are already taught.
      .filter((key) => new RegExp(`${key}\\?:`).test(signature))
    if (required.length) result.push({ name, fields: required })
  }
  return result.sort((a, b) => a.name.localeCompare(b.name))
}

function reference(): string {
  const hidden = hiddenRequiredFields()
    .map((entry) => `- \`${entry.name}\`: ${entry.fields.join(', ')}`)
    .join('\n')
  const livecraft = livecraftComponentDefinitions
    .map((component) => {
      const fields = Object.entries(component.props.shape).map(
        ([key, schema]) => `${key}: ${(schema as { type?: string }).type ?? 'unknown'}`,
      )
      return `- \`${component.name}(${fields.join(', ')})\` — ${component.description}`
    })
    .join('\n')
  return `# OpenUI components available in Livecraft

This reference is generated from the installed OpenUI library, so it matches what the chat renders. Arguments are positional; omit trailing optional ones and pass \`null\` to skip an optional slot in the middle.

## Supply every position for these components
The library's schema requires the fields below even though its own signature lists them as optional, and a missing one drops the whole statement. Write every argument for these components and pass \`null\` for any you do not need, e.g. \`BoldText("text", "Shipped", null, "text", "md")\`.

${hidden}

## Livecraft components
${livecraft}

## Livecraft addition to \`Button\`
- \`${allowResubmitDefinition.name}\` (last argument, ${allowResubmitDefinition.type}, optional) — ${allowResubmitDefinition.description}

## How Livecraft treats actions
A \`Button\` inside a \`Form\` sends its label plus the chosen field values as the user's next message after a confirmation dialog. A \`Button\` outside a form, and \`DraftPrompt\`, only stage text in the composer. Nothing else in a generated card can act: \`@ToAssistant\`, \`@OpenUrl\`, \`Query\` and \`Mutation\` render but have no effect, so prefer \`DraftPrompt\`.

## Stock library reference
The rest of this document is OpenUI's own generated prompt. Its framing ("your ENTIRE response must be openui-lang") does not apply in Livecraft: put the program in an \`openui\` fence and write normal Markdown around it.

${openuiLibrary.prompt(openuiPromptOptions)}
`
}

export default function registerOpenUiComponents(pi: ExtensionAPI): void {
  let skillDir: string | undefined

  pi.on('resources_discover', async () => {
    // Written once per process; the stock library cannot change underneath a running Pi.
    skillDir ??= await write()
    return { skillPaths: [skillDir] }
  })
}

/**
 * A fixed, predictable location rather than a temp dir: the content is identical for every session,
 * so there is nothing to collide over, and a stable path is easier to inspect and reason about.
 * Rewritten on each session start, so it can never go stale against the installed library.
 */
export function skillDirectory(): string {
  return join(homedir(), '.pi', 'livecraft', 'skills', SKILL_NAME)
}

async function write(): Promise<string> {
  const dir = skillDirectory()
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'SKILL.md'),
    `---\nname: ${SKILL_NAME}\ndescription: ${SKILL_DESCRIPTION}\n---\n\n${reference()}`,
  )
  return join(dir, '..')
}
