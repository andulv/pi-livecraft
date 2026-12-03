import { isObject } from './is-object.ts'
import type { SessionEnvironmentToolDefinition } from './types.ts'

const maxDefinitionChars = 64 * 1024
const maxReportDefinitionChars = 512 * 1024

/** Each report admits complete definitions only, with both per-tool and aggregate limits. */
export function createToolDefinitionReader(): (
  value: unknown,
) => SessionEnvironmentToolDefinition | undefined {
  let remaining = maxReportDefinitionChars
  return (value) => {
    const limit = Math.min(maxDefinitionChars, remaining)
    if (
      limit <= 0 || !isObject(value) || typeof value.description !== 'string'
      || value.description.length > limit || !isObject(value.parameters)
    ) return undefined
    const definition: SessionEnvironmentToolDefinition = {
      description: value.description,
      parameters: value.parameters,
    }
    if (typeof value.promptSnippet === 'string' && value.promptSnippet) {
      definition.promptSnippet = value.promptSnippet
    }
    if (
      Array.isArray(value.promptGuidelines) && value.promptGuidelines.length > 0
      && value.promptGuidelines.every((item) => typeof item === 'string')
    ) definition.promptGuidelines = value.promptGuidelines
    try {
      const chars = JSON.stringify(definition).length
      if (chars > limit) return undefined
      remaining -= chars
      return definition
    } catch {
      return undefined
    }
  }
}
