import { Type } from 'typebox'
import { defineSubagent } from '../define.ts'

const parameters = Type.Object({
  brief: Type.String({
    minLength: 1,
    description:
      'The complete consultation brief: the question to answer and every piece of context or material the consultant may use. The consultant has no tools, so anything it needs must be in this brief or in `files`.',
  }),
})

export default defineSubagent<{ brief: string }>({
  name: 'consultant',
  promptSnippet:
    'Use subagent_consultant for a tool-free second opinion: give it a complete brief (optionally with `files`), and it returns one standalone answer',
  promptGuidelines: [
    'When you need an independent, tool-free answer to a self-contained question, use subagent_consultant. It has no tools and cannot fetch anything itself: put the full question and all material it needs into `brief`, or point `files` at text files whose contents are embedded at spawn.',
  ],
  description:
    'Tool-free advisor with no tools at all. All context must be provided by the caller in `brief` (and optionally `files`); it returns one complete, standalone answer.',
  parameters,
  task: ({ brief }) => brief.trim(),
  systemPrompt:
    `You are a consultant with no tools. You cannot read files, search, run commands, or ask follow-up questions; there is no back-and-forth. Everything you may use is in your initial message: the caller's brief and any file contents Pi embedded as <file name="..."> blocks.

Answer the brief directly and completely, in one pass. Lead with your conclusion, then give the reasoning, trade-offs, caveats, and concrete next steps or follow-up questions worth considering. Base claims on the provided material and your own knowledge; say so when a conclusion depends on an assumption or on information the caller did not provide.

Output will be consumed by an LLM, so keep it dense and structured without pleasantries or filler. Stay within the final report limit.`,
  tools: [],
  models: [
    'fireworks/accounts/fireworks/models/deepseek-v4p1-flash',
    'fireworks/accounts/fireworks/models/glm-5p3-flash',
    'openai-codex/gpt-6-luna',
  ],
  modelSelection: 'random',
  thinking: 'medium',
  // Tool-free agent: thinking is the only quality lever, so effort drives it;
  // tool-call budgets stay 0 (guard inert) and the timeout stays a backstop.
  thinkingByEffort: {
    quick: 'minimal',
    standard: 'medium',
    deep: 'high',
  },
  effort: {
    quick: { timeoutMs: 60_000, softToolCalls: 0, hardToolCalls: 0 },
    standard: { timeoutMs: 150_000, softToolCalls: 0, hardToolCalls: 0 },
    deep: { timeoutMs: 300_000, softToolCalls: 0, hardToolCalls: 0 },
  },
  defaultEffort: 'standard',
  maxOutputChars: 12_000,
})
