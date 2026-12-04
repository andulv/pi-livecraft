import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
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

function reference(): string {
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

async function write(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'livecraft-openui-skill-'))
  await mkdir(join(dir, SKILL_NAME), { recursive: true })
  await writeFile(
    join(dir, SKILL_NAME, 'SKILL.md'),
    `---\nname: ${SKILL_NAME}\ndescription: ${SKILL_DESCRIPTION}\n---\n\n${reference()}`,
  )
  return dir
}
