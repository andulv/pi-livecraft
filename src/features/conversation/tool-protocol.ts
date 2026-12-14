import { isObject } from '../../../shared/is-object.ts'
import type { JsonObject } from '../../../shared/types.ts'

export interface ToolCall {
  id: string
  name: string
  args: unknown
  /** Extension-reported run metadata; present on settled calls and live subagent progress. */
  details?: unknown
}

export interface ToolResult {
  toolCallId: string
  toolName: string
  content: unknown
  isError: boolean
  details?: unknown
  /** Pi saves bounded child-call metadata, but not their output. */
  nestedCalls?: unknown
}

export interface ToolExecutionUpdate {
  toolCallId: string
  toolName: string
  partialResult: ToolResult
}

export interface ToolCallUpdate {
  call: ToolCall
  contentIndex: number
  delta: string
  phase: 'start' | 'delta' | 'end'
}

export interface ToolExecution extends ToolCall {
  /** The Pi-assigned ID of the tool that made this call, absent on model-issued calls. */
  parentToolCallId?: string
  contentIndex?: number
  /** Retains delta-only JSON while public RPC omits partial assistant messages. */
  rawArguments?: string
  partialResult?: ToolResult
  result?: ToolResult
  status: 'generating' | 'running' | 'interrupted'
  /** Client clock time of the first event that revealed this call; never sent by Pi. */
  startedAt?: number
}

/**
 * Retains one result per message object so unchanged history keeps a stable call identity.
 * Protocol messages are replaced rather than mutated, so object identity tracks their content.
 */
const callsByMessage = new WeakMap<JsonObject, ToolCall[]>()

/** Extracts every tool call embedded in an assistant message's content array. */
export function toolCallsInMessage(message: JsonObject): ToolCall[] {
  if (message.role !== 'assistant' || !Array.isArray(message.content)) return []

  const cached = callsByMessage.get(message)
  if (cached) return cached
  const calls = message.content.flatMap((part) => {
    const call = toolCallFromValue(part)
    return call ? [call] : []
  })
  callsByMessage.set(message, calls)
  return calls
}

/** Extracts each step of a tool call to track its raw arguments while they are generated. */
export function toolCallInUpdate(event: JsonObject): ToolCallUpdate | null {
  if (event.type !== 'message_update' || !isObject(event.assistantMessageEvent)) return null
  const update = event.assistantMessageEvent
  if (
    update.type !== 'toolcall_start' && update.type !== 'toolcall_delta'
    && update.type !== 'toolcall_end'
  ) return null
  if (!Number.isSafeInteger(update.contentIndex) || (update.contentIndex as number) < 0) return null

  const call = update.type === 'toolcall_end'
    ? toolCallFromValue(update.toolCall)
    : toolCallFromPartial(update.partial, update.contentIndex as number) ?? {
      id: '',
      name: '',
      args: {},
    }
  if (!call) return null

  return {
    call,
    contentIndex: update.contentIndex as number,
    delta: update.type === 'toolcall_delta' && typeof update.delta === 'string' ? update.delta : '',
    phase: update.type === 'toolcall_start'
      ? 'start'
      : update.type === 'toolcall_delta'
      ? 'delta'
      : 'end',
  }
}

/** Applies a streaming step while preserving raw JSON and the call's final identity. */
export function applyToolCallUpdate(
  executions: ToolExecution[],
  update: ToolCallUpdate,
  draftId?: string,
): ToolExecution[] {
  if (update.phase === 'start') {
    const previousInterrupted = executions.map((execution) =>
      execution.status === 'generating' && execution.contentIndex === update.contentIndex
        ? { ...execution, status: 'interrupted' as const }
        : execution
    )
    return [...previousInterrupted, {
      ...update.call,
      contentIndex: update.contentIndex,
      id: update.call.id || draftId || crypto.randomUUID(),
      status: 'generating',
      startedAt: Date.now(),
    }]
  }

  let matched = false
  const updated = executions.map((execution) => {
    if (
      matched || execution.status !== 'generating' || execution.contentIndex !== update.contentIndex
    ) return execution
    matched = true
    if (update.phase === 'end') {
      return {
        ...execution,
        ...update.call,
        status: 'running' as const,
        // The parsed call supersedes the (potentially large) accumulated JSON.
        rawArguments: update.call.args === undefined ? execution.rawArguments : undefined,
      }
    }

    const rawArguments = `${execution.rawArguments ?? ''}${update.delta}`
    // Arguments serialize as a JSON object, so an accumulation that has not reached its
    // closing brace cannot parse. Skipping those attempts keeps a long argument linear
    // instead of reparsing every prefix once per delta.
    const parsedArguments = rawArguments.trimEnd().endsWith('}')
      ? parseToolArguments(rawArguments)
      : undefined
    return {
      ...execution,
      ...update.call,
      id: update.call.id || execution.id,
      args: parsedArguments ?? update.call.args,
      rawArguments,
    }
  })
  if (matched) return updated

  const rawArguments = update.phase === 'delta' ? update.delta : undefined
  return [...executions, {
    ...update.call,
    args: rawArguments ? parseToolArguments(rawArguments) ?? update.call.args : update.call.args,
    contentIndex: update.contentIndex,
    id: update.call.id || draftId || crypto.randomUUID(),
    rawArguments,
    status: update.phase === 'end' ? 'running' : 'generating',
    startedAt: Date.now(),
  }]
}

/** Freezes calls whose generation produced no end event. */
export function interruptToolCallGeneration(executions: ToolExecution[]): ToolExecution[] {
  if (!executions.some((execution) => execution.status === 'generating')) return executions
  return executions.map((execution) =>
    execution.status === 'generating'
      ? { ...execution, status: 'interrupted' }
      : execution
  )
}

/** Reads the execution identity and its parent from Pi's start event, stamping when it arrived. */
export function toolExecutionInStartEvent(event: JsonObject): ToolExecution | null {
  if (
    event.type !== 'tool_execution_start' || typeof event.toolCallId !== 'string'
    || typeof event.toolName !== 'string'
  ) return null
  return {
    id: event.toolCallId,
    name: event.toolName,
    args: event.args,
    status: 'running',
    startedAt: Date.now(),
    ...(typeof event.parentToolCallId === 'string'
      ? { parentToolCallId: event.parentToolCallId }
      : {}),
  }
}

/** Extracts a validated tool execution update that carries a partial result from Pi. */
export function toolExecutionUpdateInEvent(event: JsonObject): ToolExecutionUpdate | null {
  if (
    event.type !== 'tool_execution_update' || typeof event.toolCallId !== 'string'
    || typeof event.toolName !== 'string'
  ) return null
  const partial = event.partialResult
  if (!isObject(partial)) return null
  return {
    toolCallId: event.toolCallId,
    toolName: event.toolName,
    partialResult: {
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      content: partial.content,
      isError: false,
      details: isObject(partial.details) ? partial.details : undefined,
    },
  }
}

/** Replaces the matching execution's partial result without touching executions that are already settled. */
export function applyToolExecutionUpdate(
  executions: ToolExecution[],
  update: ToolExecutionUpdate,
): ToolExecution[] {
  const index = executions.findIndex((execution) => execution.id === update.toolCallId)
  const execution = executions[index]
  if (!execution || execution.status !== 'running' || execution.result) return executions
  return executions.with(index, { ...execution, partialResult: update.partialResult })
}

/** Once a tool settles its preview is never rendered again. Some extensions send
 * presentation metadata only with progress, so keep that fallback, not the output. */
export function applyToolExecutionResult(
  executions: ToolExecution[],
  result: ToolResult,
): ToolExecution[] {
  const index = executions.findIndex(execution => execution.id === result.toolCallId)
  const execution = executions[index]
  if (!execution) return executions
  const partial = execution.partialResult
  const partialResult = result.details == null && partial?.details != null
    ? { ...partial, content: undefined }
    : undefined
  return executions.with(index, { ...execution, result, partialResult })
}

/** Reads Pi's authoritative monotonic execution duration when the tool actually ran. */
export function toolExecutionDurationInEvent(event: JsonObject): number | undefined {
  if (event.type !== 'tool_execution_end') return undefined
  return typeof event.durationMs === 'number' && Number.isFinite(event.durationMs)
      && event.durationMs >= 0
    ? event.durationMs
    : undefined
}

/** Picks out a validated tool result from a toolResult message, or returns null. */
export function toolResultInMessage(message: JsonObject): ToolResult | null {
  if (
    message.role !== 'toolResult' || typeof message.toolCallId !== 'string'
    || typeof message.toolName !== 'string'
  ) return null
  return {
    toolCallId: message.toolCallId,
    toolName: message.toolName,
    content: message.content,
    isError: message.isError === true,
    details: message.details,
    ...(message.nestedCalls === undefined ? {} : { nestedCalls: message.nestedCalls }),
  }
}

export function isToolCallPending(result: ToolResult | undefined): boolean {
  return result === undefined
}

/** Flattens arbitrary tool output into a single string, handling nested content arrays. */
export function toolContentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (isObject(content) && 'content' in content) return toolContentText(content.content)
  if (!Array.isArray(content)) return ''
  return content
    .flatMap((part) =>
      isObject(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : []
    )
    .join('\n')
}

function toolCallFromValue(value: unknown): ToolCall | null {
  if (
    !isObject(value) || value.type !== 'toolCall' || typeof value.id !== 'string'
    || typeof value.name !== 'string'
  ) return null
  return { id: value.id, name: value.name, args: value.arguments }
}

function toolCallFromPartial(value: unknown, contentIndex: number): ToolCall | null {
  if (!isObject(value) || !Array.isArray(value.content)) return null
  return toolCallFromValue(value.content[contentIndex])
}

export function parseToolArguments(value: string): unknown | undefined {
  if (!value) return undefined
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}
