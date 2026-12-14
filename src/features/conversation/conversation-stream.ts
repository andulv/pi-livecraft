import { workload } from '../diagnostics/workload.ts'
import type { LiveMessage } from './message-reconciliation.ts'
import type { ToolExecution } from './tool-protocol.ts'

interface StreamFrame {
  liveMessages: LiveMessage[]
  toolExecutions: ToolExecution[]
  /** Stable while just arguments or partial output change. Only read IDs and results here. */
  toolSummary: ToolExecution[]
}

/** A sibling call can start while another is streaming. The stable badge snapshot
 * must not pin that older version of the other call's arguments or preview. */
function summaryWithoutDrafts(tools: ToolExecution[]): ToolExecution[] {
  if (!tools.some(tool => tool.partialResult || tool.rawArguments || tool.status === 'generating'))
    return tools
  return tools.map(tool =>
    tool.partialResult || tool.rawArguments || tool.status === 'generating'
      ? { ...tool, partialResult: undefined, rawArguments: undefined, args: undefined }
      : tool
  )
}

/**
 * One publisher per runtime. The thread consumes whole frames; the rail needs only tool
 * changes. Neither observer needs to schedule a React update in the application root.
 */
export class ConversationStream {
  readonly #listeners = new Set<() => void>()
  #frame: StreamFrame = { liveMessages: [], toolExecutions: [], toolSummary: [] }

  subscribe = (listener: () => void): () => void => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  getSnapshot = (): StreamFrame => this.#frame
  getTools = (): ToolExecution[] => this.#frame.toolExecutions
  getToolSummary = (): ToolExecution[] => this.#frame.toolSummary

  publish(
    liveMessages = this.#frame.liveMessages,
    toolExecutions = this.#frame.toolExecutions,
  ): void {
    const previous = this.#frame
    if (previous.liveMessages === liveMessages && previous.toolExecutions === toolExecutions) return
    const unchanged = previous.toolExecutions === toolExecutions
      || (previous.toolSummary.length === toolExecutions.length
        && toolExecutions.every((tool, index) => {
          const before = previous.toolSummary[index]
          return before?.id === tool.id && before.result === tool.result
        }))
    workload.frames++
    this.#frame = {
      liveMessages,
      toolExecutions,
      toolSummary: unchanged ? previous.toolSummary : summaryWithoutDrafts(toolExecutions),
    }
    for (const notify of this.#listeners) notify()
  }
}
