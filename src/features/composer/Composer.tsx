import { workload } from '../diagnostics/workload.ts'
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type FormEvent,
} from 'react'
import { Tooltip } from '../../components/Tooltip.tsx'
import type {
  BasaltSamplingDefaults,
  JsonObject,
  PromptTemplate,
  SessionSnapshot,
  SessionSummary,
} from '../../../shared/types.ts'
import { canAutoFocusComposer } from './composer-focus.ts'
import { maxComposerImages, prepareComposerImage, type ComposerImage } from './composer-images.ts'
import {
  compactCommandInstructions,
  composerDraftKey,
  ensureLocalCommands,
  formatSessionStats,
  isCommandDraft,
  isNameCommandDraft,
  isObject,
  nameCommandArgument,
  readComposerDraft,
} from './composer-utils.ts'
import { AgentSelect } from './selects/AgentSelect.tsx'
import { BehaviorSelect } from './selects/BehaviorSelect.tsx'
import { ModelSelect } from './selects/ModelSelect.tsx'
import { PromptSelect } from './selects/PromptSelect.tsx'
import { SummarySelect } from './selects/SummarySelect.tsx'
import { ThinkingSelect } from './selects/ThinkingSelect.tsx'
import { BasaltSamplingSelect } from './selects/BasaltSamplingSelect.tsx'
import { VerbositySelect } from './selects/VerbositySelect.tsx'
import { ContextUsage } from './status-bar/SessionStats.tsx'
import { shubCompactTokens } from '../../../shared/shub-agent-session.ts'

/** Static options for the Improve-prompt dropdown; hoisted to a module constant so the select never re-renders for it. */
const improveOptions = [
  { label: 'Clarify', value: 'clarify' },
  { label: 'Ideate', value: 'ideate' },
  { label: 'Precise', value: 'precise' },
]

/** Provides user input and session commands while reflecting the current Pi state. */
export const Composer = memo(function Composer({
  session,
  snapshot,
  agentBusy,
  agentOptions,
  agentOptionsLoading,
  selectedAgent,
  agentLoading,
  showAgentSelector,
  onAgentChange,
  onRequestAgentOptions,
  onCommand,
  commands,
  running,
  onSend,
  onAbort,
  onImprovePrompt,
  onSavePrompt,
  onError,
  onOpenCompaction,
  requestedSelect,
  onSelectOpened,
  submitRequest = 0,
  focusRequest,
  draftRequest,
  onDraftApplied,
  onDraftChange,
  persistDrafts = true,
  readOnly = false,
  shubContextTokens,
  basaltSamplingDefaults,
}: {
  session: SessionSummary
  snapshot: SessionSnapshot
  agentBusy: boolean
  agentOptions: string[]
  agentOptionsLoading: boolean
  selectedAgent: string
  agentLoading: boolean
  showAgentSelector: boolean
  onAgentChange: (agent: string) => void
  onRequestAgentOptions: () => void
  onCommand: (command: JsonObject) => Promise<JsonObject>
  commands: JsonObject[]
  running: boolean
  onSend: (
    message: string,
    images: JsonObject[],
    behavior: 'steer' | 'followUp',
    isCommand: boolean,
  ) => Promise<void>
  onAbort: () => Promise<JsonObject>
  /** Opens the manual compaction dialog from the context meter. */
  onOpenCompaction?: () => void
  onImprovePrompt: (
    prompt: string,
    direction?: string,
  ) => Promise<{ prompt: string; cost?: number }>
  onSavePrompt: (
    scope: 'global' | 'project',
    name: string,
    content: string,
  ) => Promise<PromptTemplate>
  onError: (cause: unknown) => void
  requestedSelect?: 'agent' | 'model' | 'thinking' | null
  onSelectOpened?: () => void
  submitRequest?: number
  focusRequest?: number
  draftRequest?: { id: string; message: string; selectAll?: boolean; append?: boolean }
  onDraftApplied?: (id: string) => void
  onDraftChange?: (sessionId: string, message: string) => void
  persistDrafts?: boolean
  readOnly?: boolean
  /** Input context size on the child's last message, shown in the read-only stub. */
  shubContextTokens?: number
  /** Basalt server sampling defaults for the session's model, shown on the Default preset. */
  basaltSamplingDefaults?: BasaltSamplingDefaults
}) {
  const draftStorageKey = composerDraftKey(session.id)
  useEffect(() => {
    workload.composerCommits++
  })
  const [message, setMessage] = useState(() =>
    persistDrafts ? readComposerDraft(draftStorageKey) : ''
  )
  const [images, setImages] = useState<ComposerImage[]>([])
  const [preparingImages, setPreparingImages] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [improving, setImproving] = useState(false)
  const [previewingPrompt, setPreviewingPrompt] = useState(false)
  const [savedPrompts, setSavedPrompts] = useState<PromptTemplate[]>([])
  const [promptSave, setPromptSave] = useState<{
    content: string
    name: string
    scope: 'global' | 'project'
  }>()
  const [savingPrompt, setSavingPrompt] = useState(false)
  const [suggestion, setSuggestion] = useState<
    { original: string; improved: string; cost?: number }
  >()
  const [openSelect, setOpenSelect] = useState<'agent' | 'model' | 'thinking' | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const promptSaveDialogRef = useRef<HTMLDialogElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const promptPreviewOriginal = useRef<string | undefined>(undefined)
  const agentTriggerRef = useRef<HTMLButtonElement>(null)
  const modelTriggerRef = useRef<HTMLButtonElement>(null)
  const thinkingTriggerRef = useRef<HTMLButtonElement>(null)
  const draftPersistTimerRef = useRef<number>(0)
  const [slashOpen, setSlashOpen] = useState(false)
  const [slashFilter, setSlashFilter] = useState('')
  const [slashIndex, setSlashIndex] = useState(-1)
  const [behavior, setBehavior] = useState<'steer' | 'followUp'>('steer')
  const model = isObject(snapshot.state?.model) ? snapshot.state.model : null
  const currentModel = model && typeof model.id === 'string' && typeof model.provider === 'string'
    ? `${model.provider}/${model.id}`
    : ''
  const selectedModel = snapshot.models.find((item) =>
    `${item.provider}/${item.id}` === currentModel
  )
  const modelInput = selectedModel?.input ?? model?.input
  const supportsImages = Array.isArray(modelInput) && modelInput.includes('image')
  const thinking = typeof snapshot.state?.thinkingLevel === 'string'
    ? snapshot.state.thinkingLevel
    : 'off'
  const responseControls = snapshot.responseControls
  const verbosity = responseControls?.verbosity ?? 'default'
  const summary = responseControls?.summary ?? 'default'
  const {
    contextClass,
    contextPercent,
    contextPercentValue,
    contextTokens,
  } = formatSessionStats(snapshot.stats)
  // Keep a ref to the latest draft so stable callbacks can read it without re-creating on every keystroke.
  const messageRef = useRef(message)
  const selectAllNextRenderRef = useRef(false)
  const appliedDraftRequest = useRef<string>(undefined)
  messageRef.current = message
  /** Snapshot commands augmented with local commands Pi does not expose. */
  const allCommands = ensureLocalCommands(commands)
  /** A Pi-provided /name command takes priority over the local rename interception. */
  const piNameCommand = commands.some((command) => String(command.name).toLowerCase() === 'name')
  const commandPending = isCommandDraft(message, allCommands)
  const promptTemplates = useMemo(() =>
    [...savedPrompts, ...snapshot.promptTemplates].filter((
      prompt,
      index,
      all,
    ) => all.findIndex((candidate) => candidate.name === prompt.name) === index), [
    savedPrompts,
    snapshot.promptTemplates,
  ])

  // Stable open-change handlers so memoized selects never re-render on a keystroke.
  const handleAgentOpenChange = useCallback(
    (open: boolean) => setOpenSelect(open ? 'agent' : null),
    [],
  )
  const handleModelOpenChange = useCallback(
    (open: boolean) => setOpenSelect(open ? 'model' : null),
    [],
  )
  const handleThinkingOpenChange = useCallback(
    (open: boolean) => setOpenSelect(open ? 'thinking' : null),
    [],
  )
  const handlePromptOpenChange = useCallback(() => setOpenSelect(null), [])

  useEffect(() => {
    if (submitRequest > 0) formRef.current?.requestSubmit()
  }, [submitRequest])

  useEffect(() => {
    if (promptSave && !promptSaveDialogRef.current?.open) promptSaveDialogRef.current?.showModal()
  }, [promptSave])

  // A remount (session switch) replays the last request, so treat it as automatic focus.
  const mountFocusRequestRef = useRef(focusRequest)
  // oxlint-disable react-hooks/exhaustive-deps
  useEffect(() => {
    if ((focusRequest ?? 0) === 0) return
    if (focusRequest === mountFocusRequestRef.current && !canAutoFocusComposer()) return
    textareaRef.current?.focus()
  }, [focusRequest])

  useEffect(() => {
    if (!requestedSelect) return
    if (requestedSelect === 'agent' && agentOptions.length === 0) {
      onRequestAgentOptions()
      return
    }
    setOpenSelect(requestedSelect)
    const trigger = requestedSelect === 'agent'
      ? agentTriggerRef.current
      : requestedSelect === 'model'
      ? modelTriggerRef.current
      : thinkingTriggerRef.current
    trigger?.focus()
    onSelectOpened?.()
  }, [onSelectOpened, requestedSelect, agentOptions.length, onRequestAgentOptions])

  useEffect(() => {
    if (!draftRequest || appliedDraftRequest.current === draftRequest.id) return
    if (draftRequest.append && (submitting || readOnly)) return
    appliedDraftRequest.current = draftRequest.id
    const current = promptPreviewOriginal.current ?? messageRef.current
    const next = draftRequest.append && current
      ? `${current}\n\n${draftRequest.message}`
      : draftRequest.message
    promptPreviewOriginal.current = undefined
    const selectAll = draftRequest.selectAll === true
    const textChanged = messageRef.current !== next
    // A select-all must wait for the requested text to be committed before the DOM can select it.
    if (selectAll && textChanged) selectAllNextRenderRef.current = true
    setDraftMessage(next)
    textareaRef.current?.focus()
    if (selectAll && !textChanged) textareaRef.current?.select()
    onDraftApplied?.(draftRequest.id)
  }, [draftRequest, onDraftApplied, readOnly, submitting])

  // Consumes a pending select-all once the requested draft text is committed to the textarea.
  useLayoutEffect(() => {
    if (!selectAllNextRenderRef.current) return
    selectAllNextRenderRef.current = false
    textareaRef.current?.select()
  }, [message])

  // Place the caret at the end when the browser restores focus on refresh.
  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (textarea && document.activeElement === textarea) {
      textarea.setSelectionRange(textarea.value.length, textarea.value.length)
    }
  }, [])

  useLayoutEffect(() => {
    onDraftChange?.(session.id, messageRef.current)
  }, [onDraftChange, session.id])

  /** Persists the draft to storage, tolerating unavailable storage (private browsing). */
  const persistDraft = useCallback((text: string): void => {
    if (!persistDrafts) return
    try {
      if (text) window.localStorage.setItem(draftStorageKey, text)
      else window.localStorage.removeItem(draftStorageKey)
    } catch {
      // Storage can be unavailable in private browsing; the in-memory draft still works.
    }
  }, [draftStorageKey, persistDrafts])

  // Flush the pending draft on unmount so switching sessions within the debounce window cannot drop the write.
  // During a prompt preview messageRef holds the preview text; prefer the saved original so the preview is never persisted.
  useEffect(() => {
    return () => {
      if (draftPersistTimerRef.current) {
        window.clearTimeout(draftPersistTimerRef.current)
        persistDraft(promptPreviewOriginal.current ?? messageRef.current)
      }
    }
  }, [persistDraft])

  /** Available commands filtered by the text after the slash. */
  const filteredCommands = allCommands.filter((command) =>
    slashOpen && String(command.name).toLowerCase().includes(slashFilter.toLowerCase())
  )

  useLayoutEffect(() => {
    const selectedCommand = formRef.current?.querySelector<HTMLElement>(
      '.slash-commands [aria-selected="true"]',
    )
    selectedCommand?.scrollIntoView({ block: 'nearest' })
  }, [slashFilter, slashIndex])

  useEffect(() => {
    if (!slashOpen) return
    const handlePointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return
      const dropdown = formRef.current?.querySelector<HTMLElement>('.slash-commands')
      if (dropdown?.contains(event.target)) return
      setSlashOpen(false)
      setSlashIndex(-1)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [slashOpen])

  /** Updates the visible draft immediately and persists it on a debounce so typing never blocks on storage I/O. */
  const setDraftMessage = useCallback((nextMessage: string, reportChange = true): void => {
    setMessage(nextMessage)
    messageRef.current = nextMessage
    if (reportChange) onDraftChange?.(session.id, nextMessage)
    window.clearTimeout(draftPersistTimerRef.current)
    draftPersistTimerRef.current = window.setTimeout(() => {
      persistDraft(nextMessage)
      draftPersistTimerRef.current = 0
    }, 400)
  }, [onDraftChange, persistDraft, session.id])

  /** Inserts the selected slash command into the textarea and closes the popover. */
  const selectSlashCommand = useCallback((name: string): void => {
    setDraftMessage(`/${name} `)
    setSlashOpen(false)
    setSlashIndex(-1)
  }, [setDraftMessage])

  /** Shows a template without persisting it, retaining the existing draft until a selection is made. */
  const previewPrompt = useCallback((prompt: PromptTemplate): void => {
    if (promptPreviewOriginal.current === undefined)
      promptPreviewOriginal.current = messageRef.current
    setPreviewingPrompt(true)
    setMessage(prompt.content)
  }, [])

  /** Restores the draft when a prompt menu preview ends without an explicit selection. */
  const endPromptPreview = useCallback((): void => {
    if (promptPreviewOriginal.current === undefined) return
    setMessage(promptPreviewOriginal.current)
    messageRef.current = promptPreviewOriginal.current
    promptPreviewOriginal.current = undefined
    setPreviewingPrompt(false)
  }, [])

  /** Replaces and persists the draft after a prompt template has been explicitly selected. */
  const selectPrompt = useCallback((prompt: PromptTemplate): void => {
    promptPreviewOriginal.current = undefined
    setPreviewingPrompt(false)
    setDraftMessage(prompt.content)
    textareaRef.current?.focus()
  }, [setDraftMessage])

  /** Opens a blank naming dialog for the selected Pi prompt scope. */
  const openPromptSaveDialog = useCallback((scope: 'global' | 'project'): void => {
    setPromptSave({ content: messageRef.current, name: '', scope })
  }, [])

  /** Persists the named template while keeping the dialog open when the backend rejects it. */
  async function savePrompt(): Promise<void> {
    if (!promptSave || savingPrompt) return
    if (!promptSaveDialogRef.current?.querySelector('input')?.reportValidity()) return
    setSavingPrompt(true)
    try {
      const saved = await onSavePrompt(promptSave.scope, promptSave.name, promptSave.content)
      setSavedPrompts((current) => [
        saved,
        ...current.filter((prompt) => prompt.name !== saved.name),
      ])
      promptSaveDialogRef.current?.close()
      setPromptSave(undefined)
    } catch (cause) {
      onError(cause)
    } finally {
      setSavingPrompt(false)
    }
  }

  /** Sends text and images in the same RPC command, restoring the draft on failure. */
  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (readOnly) return
    const nextMessage = message.trim()
    if (preparingImages || (!nextMessage && images.length === 0)) return
    if (images.length > 0 && !supportsImages) {
      onError('The selected model does not accept images.')
      return
    }
    setSubmitting(true)
    setSuggestion(undefined)
    // Keep the pending session protected until its prompt succeeds or the draft is restored.
    setDraftMessage('', false)
    setImages([])
    try {
      const compactInstructions = compactCommandInstructions(nextMessage)
      if (compactInstructions !== null) {
        await onCommand({
          type: 'compact',
          ...(compactInstructions ? { customInstructions: compactInstructions } : {}),
        })
        return
      }
      // /name renames the live session through Pi's native RPC; a draft without an
      // argument is swallowed so it never reaches the model as a prompt. A Pi-provided
      // command of the same name is forwarded untouched instead.
      if (isNameCommandDraft(nextMessage) && !piNameCommand) {
        const name = nameCommandArgument(nextMessage)
        if (name) await onCommand({ type: 'set_session_name', name })
        return
      }
      await onSend(
        nextMessage,
        images.map(({ data, mimeType }) => ({ type: 'image', data, mimeType })),
        behavior,
        commandPending,
      )
    } catch (cause) {
      setDraftMessage(nextMessage)
      setImages(images)
      onError(cause)
    } finally {
      onDraftChange?.(session.id, messageRef.current)
      setSubmitting(false)
    }
  }

  /** Produces an isolated rewrite while preserving the source text for an explicit comparison. */
  const improveDraft = useCallback(async (direction?: string): Promise<void> => {
    const original = messageRef.current.trim()
    if (!original || improving) return
    setImproving(true)
    setSuggestion(undefined)
    try {
      const result = await onImprovePrompt(original, direction)
      setSuggestion({ original, improved: result.prompt, cost: result.cost })
    } catch (cause) {
      onError(cause)
    } finally {
      setImproving(false)
    }
  }, [improving, onImprovePrompt, onError])

  /** Prepares pasted images locally to bound the HTTP body and context sent to the model. */
  async function handlePaste(event: ReactClipboardEvent<HTMLTextAreaElement>): Promise<void> {
    const files = Array.from(event.clipboardData.files).filter((file) =>
      file.type.startsWith('image/')
    )
    if (files.length === 0 || submitting) return
    event.preventDefault()
    const pastedText = event.clipboardData.getData('text/plain')
    const { selectionEnd, selectionStart } = event.currentTarget
    if (pastedText)
      setDraftMessage(
        `${message.slice(0, selectionStart)}${pastedText}${message.slice(selectionEnd)}`,
      )

    const remaining = maxComposerImages - images.length
    if (remaining <= 0) {
      onError(`A message can contain at most ${maxComposerImages} images.`)
      return
    }
    setPreparingImages(true)
    try {
      const prepared = await Promise.all(files.slice(0, remaining).map(prepareComposerImage))
      const accepted = prepared.filter((image): image is ComposerImage => image !== null)
      setImages((current) => [...current, ...accepted].slice(0, maxComposerImages))
      if (accepted.length !== files.length)
        onError(`Some images could not be prepared (maximum: ${maxComposerImages}).`)
    } catch (cause) {
      onError(cause)
    } finally {
      setPreparingImages(false)
    }
  }

  if (readOnly) {
    const contextLabel = shubContextTokens !== undefined && shubContextTokens > 0
      ? `Context: ${shubCompactTokens(shubContextTokens)} tok`
      : undefined
    return (
      <form
        className='composer composer-read-only'
        onSubmit={(event) => void submit(event)}
        ref={formRef}
      >
        <span aria-hidden='true' className='composer-read-only-icon'>↳</span>
        <span className='composer-read-only-body'>
          <strong>Subagent session</strong>
          <small>This session is read-only.</small>
          {contextLabel && <small className='composer-read-only-context'>{contextLabel}</small>}
        </span>
      </form>
    )
  }

  return (
    <form
      className={`composer${previewingPrompt ? ' previewing-prompt' : ''}`}
      onSubmit={(event) => void submit(event)}
      ref={formRef}
    >
      {images.length > 0 && (
        <div aria-label='Images to send' className='composer-images'>
          {images.map((image, index) => (
            <div className='composer-image' key={image.id}>
              <img
                alt={`Image ${index + 1} to send`}
                src={`data:${image.mimeType};base64,${image.data}`}
              />
              <button
                aria-label={`Remove image ${index + 1}`}
                disabled={submitting}
                onClick={() => setImages((current) => current.filter(({ id }) => id !== image.id))}
                type='button'
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      {slashOpen && filteredCommands.length > 0 && (
        <div className='slash-commands' role='listbox'>
          {filteredCommands.map((command, index) => (
            <div
              aria-selected={index === slashIndex}
              className={`slash-command-item${index === slashIndex ? ' selected' : ''}`}
              key={String(command.name)}
              onClick={() => selectSlashCommand(String(command.name))}
              onMouseDown={(event) => event.preventDefault()}
              role='option'
            >
              <span className='slash-command-name'>/{String(command.name)}</span>
              {typeof command.description === 'string' && (
                <span className='slash-command-desc'>{command.description}</span>
              )}
            </div>
          ))}
        </div>
      )}
      <textarea
        aria-label='Message'
        disabled={submitting}
        onPaste={(event) => void handlePaste(event)}
        ref={textareaRef}
        value={message}
        onChange={(event) => {
          const next = event.target.value
          setDraftMessage(next)
          if (next.startsWith('/') && allCommands.length > 0) {
            setSlashOpen(true)
            setSlashFilter(next.slice(1))
            setSlashIndex(0)
          } else {
            setSlashOpen(false)
          }
        }}
        onKeyDown={(event) => {
          if (slashOpen && filteredCommands.length > 0) {
            if (event.key === 'Escape') {
              event.preventDefault()
              setSlashOpen(false)
              return
            }
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setSlashIndex((index) => Math.min(index + 1, filteredCommands.length - 1))
              return
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault()
              setSlashIndex((index) => Math.max(index - 1, 0))
              return
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
              event.preventDefault()
              const target = slashIndex >= 0 ? filteredCommands[slashIndex] : filteredCommands[0]
              if (target) selectSlashCommand(String(target.name))
              return
            }
            return
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }
        }}
        placeholder='Ask Pi…  / for commands'
        rows={3}
      />
      {suggestion && (
        <section
          aria-label='Prompt improvement suggestion'
          aria-live='polite'
          className='prompt-suggestion'
        >
          <div className='prompt-comparison'>
            <div>
              <strong>Original</strong>
              <p>{suggestion.original}</p>
            </div>
            <div>
              <strong>Suggestion</strong>
              <p>{suggestion.improved}</p>
            </div>
          </div>
          <div className='prompt-suggestion-meta'>
            {suggestion.cost !== undefined && (
              <span className='prompt-improvement-cost'>
                Improvement cost: ${suggestion.cost.toFixed(4)}
              </span>
            )}
          </div>
          <div className='prompt-suggestion-actions'>
            <button
              onClick={() => {
                setSuggestion(undefined)
                textareaRef.current?.focus()
              }}
              type='button'
            >
              Ignore
            </button>
            <button
              className='accept'
              onClick={() => {
                setDraftMessage(suggestion.improved)
                setSuggestion(undefined)
                textareaRef.current?.focus()
              }}
              type='button'
            >
              Use suggestion
            </button>
          </div>
        </section>
      )}
      <div className='composer-footer'>
        <div className='composer-actions'>
          <div className='composer-tools'>
            <Tooltip label='More composer actions'>
              <PromptSelect
                canImprove={Boolean(message.trim()) && !improving && !submitting}
                canSave={Boolean(message.trim()) && !previewingPrompt}
                improving={improving}
                improveOptions={improveOptions}
                onImprove={(direction) => void improveDraft(direction)}
                onOpenChange={handlePromptOpenChange}
                onPreview={previewPrompt}
                onPreviewEnd={endPromptPreview}
                onSave={openPromptSaveDialog}
                onSelect={selectPrompt}
                prompts={promptTemplates}
              />
            </Tooltip>
            {showAgentSelector && (
              <AgentSelect
                agentOptions={agentOptions}
                selectedAgent={selectedAgent}
                agentLoading={agentLoading}
                agentBusy={agentBusy || agentOptionsLoading}
                onAgentChange={onAgentChange}
                onRequestOptions={onRequestAgentOptions}
                open={openSelect === 'agent'}
                onOpenChange={handleAgentOpenChange}
                triggerRef={agentTriggerRef}
              />
            )}
            <ModelSelect
              models={snapshot.models}
              currentModel={currentModel}
              onCommand={onCommand}
              onError={onError}
              open={openSelect === 'model'}
              onOpenChange={handleModelOpenChange}
              triggerRef={modelTriggerRef}
            />
            <ThinkingSelect
              thinking={thinking}
              levels={snapshot.thinkingLevels}
              onCommand={onCommand}
              onError={onError}
              open={openSelect === 'thinking'}
              onOpenChange={handleThinkingOpenChange}
              triggerRef={thinkingTriggerRef}
            />
            {snapshot.basaltSampling?.supported && (
              <BasaltSamplingSelect
                preset={snapshot.basaltSampling.preset ?? 'default'}
                serverDefaults={basaltSamplingDefaults}
                onCommand={onCommand}
                onError={onError}
              />
            )}
            {responseControls?.supported && (
              <>
                <VerbositySelect
                  verbosity={verbosity}
                  onCommand={onCommand}
                  onError={onError}
                />
                <SummarySelect
                  summary={summary}
                  onCommand={onCommand}
                  onError={onError}
                />
              </>
            )}
          </div>
          <div className='composer-primary-actions'>
            <ContextUsage
              contextClass={contextClass}
              contextPercent={contextPercent}
              contextPercentValue={contextPercentValue}
              contextTokens={contextTokens}
              onOpen={readOnly ? undefined : onOpenCompaction}
            />
            <span className='composer-stop-slot'>
              {running && (
                <Tooltip label='Stop generation'>
                  <button
                    aria-label='Stop generation'
                    className='icon-button danger'
                    onClick={() => void onAbort().catch(onError)}
                    type='button'
                  >
                    <svg aria-hidden='true' viewBox='0 0 16 16'>
                      <rect height='8' rx='1.5' width='8' x='4' y='4' />
                    </svg>
                  </button>
                </Tooltip>
              )}
            </span>
            <div className={`composer-send-group${running ? ' running' : ''}`}>
              <Tooltip
                label={running
                  ? 'Steer agent (Enter)'
                  : commandPending
                  ? 'Run command (Enter)'
                  : 'Send message (Enter)'}
              >
                <button
                  aria-label={running
                    ? 'Steer agent'
                    : commandPending
                    ? 'Run command'
                    : 'Send message'}
                  className={`icon-button send${commandPending ? ' command' : ''}`}
                  disabled={submitting || preparingImages
                    || (!message.trim() && images.length === 0)}
                  type='submit'
                >
                  {commandPending
                    ? (
                      <svg aria-hidden='true' viewBox='0 0 16 16'>
                        <path d='M9.2 1.5 3.5 8.4h3.2l-.3 6.1 6.1-7.4H9.1l.1-5.6Z' />
                      </svg>
                    )
                    : (
                      <svg aria-hidden='true' viewBox='0 0 16 16'>
                        <path d='m2.5 2.5 11 5.5-11 5.5 1.8-5.1L9 8 4.3 7.6z' />
                      </svg>
                    )}
                </button>
              </Tooltip>
              {running && <BehaviorSelect behavior={behavior} onChange={setBehavior} />}
            </div>
          </div>
        </div>
      </div>
      {promptSave && (
        <dialog
          aria-labelledby='prompt-save-title'
          className='prompt-save-dialog'
          onCancel={(event) => {
            if (savingPrompt) event.preventDefault()
            else setPromptSave(undefined)
          }}
          onClose={() => setPromptSave(undefined)}
          ref={promptSaveDialogRef}
        >
          <div>
            <header>
              <span>{promptSave.scope === 'global' ? 'Global prompt' : 'Project prompt'}</span>
              <h2 id='prompt-save-title'>Save prompt</h2>
              <p>
                {promptSave.scope === 'global'
                  ? '~/.pi/agent/prompts/<name>.md'
                  : '.pi/prompts/<name>.md'}
              </p>
            </header>
            <label htmlFor='prompt-save-name'>Prompt name</label>
            <input
              aria-describedby='prompt-save-hint'
              autoFocus
              id='prompt-save-name'
              maxLength={80}
              onChange={(event) => setPromptSave({ ...promptSave, name: event.target.value })}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                void savePrompt()
              }}
              pattern='[A-Za-z0-9][A-Za-z0-9_-]{0,79}'
              required
              spellCheck={false}
              value={promptSave.name}
            />
            <small id='prompt-save-hint'>
              Letters, numbers, hyphens, and underscores. This becomes the /command name.
            </small>
            <div className='prompt-save-actions'>
              <button
                disabled={savingPrompt}
                onClick={() => promptSaveDialogRef.current?.close()}
                type='button'
              >
                Cancel
              </button>
              <button
                className='primary'
                disabled={savingPrompt}
                onClick={() => void savePrompt()}
                type='button'
              >
                {savingPrompt ? 'Saving…' : 'Save prompt'}
              </button>
            </div>
          </div>
        </dialog>
      )}
    </form>
  )
})
