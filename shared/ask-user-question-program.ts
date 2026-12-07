/**
 * Pi-side check for `ask_user_question` programs. Kept apart from `ask-user-question.ts` so the
 * frontend's main bundle never loads the OpenUI library through the protocol module.
 */

interface ElementNode {
  type: 'element'
  typeName: string
  props: Record<string, unknown>
}

/**
 * Parses the program with the same library the conversation renders and returns every reason it
 * cannot ask anything; an empty list means it renders with a way to submit. The library is loaded
 * on first use so Pi startup does not pay for it.
 */
export async function checkAskUserQuestionProgram(ui: string): Promise<string[]> {
  const [{ createParser }, { library }] = await Promise.all([
    import('@openuidev/react-lang'),
    import('../shared/openui-library.ts'),
  ])
  const result = createParser(library.toJSONSchema(), library.root).parse(ui)
  const problems = result.meta.errors.map((error) =>
    `${error.component ?? 'statement'}${
      error.statementId ? ` "${error.statementId}"` : ''
    }: ${error.message}`
  )
  if (result.meta.unresolved.length > 0)
    problems.push(`Undefined references: ${result.meta.unresolved.join(', ')}`)
  if (!result.root) {
    problems.push('The program has no `root` statement that renders.')
    return problems
  }

  let submitTargets = 0
  const visit = (value: unknown, inForm: boolean): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, inForm)
      return
    }
    if (!isElement(value)) return
    const form = value.typeName === 'Questions' || value.typeName === 'Form'
    if (form) submitTargets += 1
    if (value.typeName === 'Question' && !inForm)
      problems.push(
        'A Question must be inside Questions([...]) or a Form, otherwise its answer is never submitted.',
      )
    for (const prop of Object.values(value.props)) visit(prop, inForm || form)
  }
  visit(result.root, false)
  if (submitTargets === 0)
    problems.push(
      'Nothing can be submitted: use root = Questions([...]) or a Form with a submit Button.',
    )
  return problems
}

function isElement(value: unknown): value is ElementNode {
  return typeof value === 'object' && value !== null
    && (value as { type?: unknown }).type === 'element'
    && typeof (value as { typeName?: unknown }).typeName === 'string'
    && typeof (value as { props?: unknown }).props === 'object'
    && (value as { props?: unknown }).props !== null
}
