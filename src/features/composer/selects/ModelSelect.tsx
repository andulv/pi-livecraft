import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import type { JsonObject } from '../../../../shared/types.ts'
import { usePinnedModels } from './model-favorites.ts'
import {
  buildListPriceIndex,
  FAVORITES_GROUP_KEY,
  filterModelGroups,
  formatContextWindow,
  groupModelOptions,
  modelCostLabel,
  providerDisplayName,
  toModelOption,
  type ListPriceIndex,
  type ModelOption,
} from './model-select-utils.ts'

const POPOVER_HEIGHT = 360

function CopyIcon() {
  return (
    <svg aria-hidden='true' viewBox='0 0 16 16'>
      <rect
        x='5.3'
        y='5.3'
        width='7'
        height='7'
        rx='1.2'
        fill='none'
        stroke='currentColor'
        strokeWidth='1.3'
      />
      <path
        d='M10.7 3.7H4.9a1.2 1.2 0 0 0-1.2 1.2v5.8'
        fill='none'
        stroke='currentColor'
        strokeLinecap='round'
        strokeWidth='1.3'
      />
    </svg>
  )
}

function InfoIcon() {
  return (
    <svg aria-hidden='true' viewBox='0 0 16 16'>
      <circle cx='8' cy='8' r='5.5' fill='none' stroke='currentColor' strokeWidth='1.4' />
      <path
        d='M8 7.2v3.3M8 5.2h.01'
        stroke='currentColor'
        strokeLinecap='round'
        strokeWidth='1.5'
      />
    </svg>
  )
}

/** Selects the active LLM model from Pi's available models, issuing a set_model command on change. */
export const ModelSelect = memo(function ModelSelect(
  { models, currentModel, onCommand, onError, open, onOpenChange, triggerRef }: {
    models: JsonObject[]
    currentModel: string
    onCommand: (command: JsonObject) => Promise<JsonObject>
    onError: (cause: unknown) => void
    open: boolean
    onOpenChange: (open: boolean) => void
    triggerRef: RefObject<HTMLButtonElement | null>
  },
) {
  const [pinned, togglePin] = usePinnedModels()
  const [highlightKey, setHighlightKey] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [infoOption, setInfoOption] = useState<ModelOption | null>(null)
  // Collapsed groups stay collapsed for the app session; favorites start expanded.
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() =>
    new Set([FAVORITES_GROUP_KEY])
  )
  const popoverRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [position, setPosition] = useState<{ top: number; left: number; width: number } | null>(
    null,
  )

  const options = models.map(toModelOption).filter((option): option is ModelOption =>
    option !== undefined
  )
  const listPrices = buildListPriceIndex(options)
  const groups = groupModelOptions(options, pinned)
  const filtering = query.trim().length > 0
  const visibleGroups = filtering ? filterModelGroups(groups, query) : groups
  // Only rows the user can see (expanded groups, filter matches) take part in selection.
  const flat: { model: ModelOption; rowKey: string }[] = []
  const flatIndex = new Map<string, number>()
  for (const group of visibleGroups) {
    if (!filtering && !expandedGroups.has(group.key)) continue
    for (const model of group.models) {
      const rowKey = `${group.key}/${model.key}`
      flatIndex.set(rowKey, flat.length)
      flat.push({ model, rowKey })
    }
  }
  const highlightIndex = highlightKey === null ? -1 : flatIndex.get(highlightKey) ?? -1
  const selected = options.find((option) => option.key === currentModel)

  // On open, highlight the active model when visible; on close, reset the filter
  // so the next open shows every group again.
  // oxlint-disable react-hooks/exhaustive-deps
  useEffect(() => {
    if (open) {
      setHighlightKey(
        flat.find(({ model }) => model.key === currentModel)?.rowKey ?? flat[0]?.rowKey ?? null,
      )
    } else {
      setQuery('')
    }
  }, [open])

  // Follow the visible rows whenever the filtered list changes under the highlight.
  useEffect(() => {
    if (!open) return
    if (highlightKey !== null && !flatIndex.has(highlightKey)) {
      setHighlightKey(flat[0]?.rowKey ?? null)
    }
  }, [query, pinned])

  // Anchor the popover to the trigger, flipping above when space below is tight.
  useLayoutEffect(() => {
    if (!open) {
      setPosition(null)
      return
    }
    const trigger = triggerRef.current
    if (!trigger) return
    const place = () => {
      const rect = trigger.getBoundingClientRect()
      const width = Math.min(Math.max(rect.width, 640), window.innerWidth - 24)
      const below = rect.bottom + 7
      const openBelow = below + POPOVER_HEIGHT <= window.innerHeight || rect.top < POPOVER_HEIGHT
      setPosition({
        top: openBelow ? below : Math.max(8, rect.top - 7 - POPOVER_HEIGHT),
        left: Math.min(Math.max(12, rect.left), window.innerWidth - width - 12),
        width,
      })
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open, triggerRef])

  // Close on outside pointer interaction; the trigger toggles via its own click handler.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (triggerRef.current?.contains(target)) return
      if (popoverRef.current?.contains(target)) return
      onOpenChange(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open, onOpenChange, triggerRef])

  // Keep the highlighted row scrolled into view during keyboard navigation.
  useEffect(() => {
    if (!open || highlightKey === null) return
    const index = flatIndex.get(highlightKey)
    if (index === undefined) return
    popoverRef
      .current
      ?.querySelector<HTMLElement>(`[data-index="${index}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [highlightKey, open, query, pinned])

  const selectModel = useCallback(
    (option: ModelOption) => {
      onOpenChange(false)
      void onCommand({ type: 'set_model', provider: option.provider, modelId: option.id })
        .catch(onError)
    },
    [onCommand, onError, onOpenChange],
  )

  const toggleGroup = useCallback((key: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  // Shared by the trigger and the filter input, both of which can hold focus while open.
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (!open || flat.length === 0) return
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setHighlightKey(flat[(highlightIndex + 1) % flat.length].rowKey)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setHighlightKey(flat[(highlightIndex - 1 + flat.length) % flat.length].rowKey)
      } else if (event.key === 'Enter') {
        event.preventDefault()
        const target = flat[highlightIndex]
        if (target) selectModel(target.model)
      } else if (event.key === 'Escape') {
        event.preventDefault()
        onOpenChange(false)
      }
    },
    [flat, highlightIndex, open, selectModel, onOpenChange],
  )

  return (
    <>
      <button
        aria-expanded={open}
        aria-haspopup='listbox'
        aria-label='Model'
        className={`composer-select model${open ? ' open' : ''}`}
        onClick={() => onOpenChange(!open)}
        onKeyDown={onKeyDown}
        ref={triggerRef}
        type='button'
      >
        <svg aria-hidden='true' className='composer-select-icon' viewBox='0 0 16 16'>
          <path
            d='m2.5 5 5.5-2.5L13.5 5 8 7.5 2.5 5Zm0 3L8 10.5 13.5 8M2.5 11 8 13.5l5.5-2.5'
            fill='none'
            stroke='currentColor'
            strokeLinejoin='round'
            strokeWidth='1.4'
          />
        </svg>
        <span className='composer-select-value'>
          {selected
            ? (
              <>
                <small className='composer-select-provider'>
                  {providerDisplayName(selected.provider)}
                </small>
                {selected.name}
              </>
            )
            : 'Choose a model'}
        </span>
      </button>
      {open && position && createPortal(
        <div
          className='model-menu'
          ref={popoverRef}
          role='listbox'
          style={{
            top: `${position.top}px`,
            left: `${position.left}px`,
            width: `${position.width}px`,
          }}
        >
          <div className='model-menu-search'>
            <label className='model-menu-search-field'>
              <svg aria-hidden='true' className='model-menu-search-icon' viewBox='0 0 16 16'>
                <circle
                  cx='7'
                  cy='7'
                  r='4.2'
                  fill='none'
                  stroke='currentColor'
                  strokeWidth='1.4'
                />
                <path
                  d='m10.2 10.2 3.3 3.3'
                  fill='none'
                  stroke='currentColor'
                  strokeLinecap='round'
                  strokeWidth='1.4'
                />
              </svg>
              <input
                aria-label='Filter models'
                autoComplete='off'
                autoFocus
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={onKeyDown}
                placeholder='Search models…'
                ref={searchRef}
                spellCheck={false}
                type='text'
                value={query}
              />
              {query !== '' && (
                <button
                  aria-label='Clear filter'
                  className='model-menu-search-clear'
                  onClick={() => {
                    setQuery('')
                    searchRef.current?.focus()
                  }}
                  type='button'
                >
                  ×
                </button>
              )}
            </label>
          </div>
          <div className='model-menu-columns' aria-hidden='true'>
            <span>Model</span>
            <span>Input</span>
            <span>Output</span>
            <span>Context</span>
            <span />
          </div>
          <div className='model-menu-list'>
            {options.length === 0
              ? <p className='model-menu-empty'>No models available.</p>
              : filtering && visibleGroups.length === 0
              ? <p className='model-menu-empty'>No models match “{query.trim()}”.</p>
              : visibleGroups.map((group) => {
                const isOpen = filtering || expandedGroups.has(group.key)
                return (
                  <div
                    aria-label={group.label}
                    className='model-menu-group'
                    key={group.key}
                    role='group'
                  >
                    {filtering
                      ? (
                        <div className='model-menu-group-label'>
                          <span className='model-menu-group-name'>{group.label}</span>
                          <span className='model-menu-group-count'>{group.models.length}</span>
                        </div>
                      )
                      : (
                        <button
                          aria-expanded={isOpen}
                          className='model-menu-group-header'
                          onClick={() => toggleGroup(group.key)}
                          type='button'
                        >
                          <svg
                            aria-hidden='true'
                            className='model-menu-chevron'
                            viewBox='0 0 16 16'
                          >
                            <path
                              d='m6 4 4 4-4 4'
                              fill='none'
                              stroke='currentColor'
                              strokeLinecap='round'
                              strokeLinejoin='round'
                              strokeWidth='1.6'
                            />
                          </svg>
                          <span className='model-menu-group-name'>{group.label}</span>
                          <span className='model-menu-group-count'>{group.models.length}</span>
                        </button>
                      )}
                    {isOpen && group.models.map((option) => {
                      const rowKey = `${group.key}/${option.key}`
                      const index = flatIndex.get(rowKey) ?? 0
                      const isHighlighted = rowKey === highlightKey
                      const isPinned = pinned.has(option.key)
                      return (
                        <div
                          aria-selected={isHighlighted}
                          className={`model-menu-item${isHighlighted ? ' highlighted' : ''}${
                            option.key === currentModel ? ' current' : ''
                          }`}
                          data-index={index}
                          key={option.key}
                          onClick={() => selectModel(option)}
                          role='option'
                        >
                          <span className='model-menu-item-copy'>
                            <span className='model-menu-name'>{option.name}</span>
                            <span className='model-menu-id'>{option.id}</span>
                          </span>
                          <ModelPricing listPrices={listPrices} option={option} />
                          <span className='model-menu-item-actions'>
                            <button
                              aria-label={`Copy ${option.provider}/${option.id}`}
                              className='model-menu-copy'
                              onClick={(event) => {
                                event.stopPropagation()
                                void navigator.clipboard.writeText(option.key).catch(onError)
                              }}
                              type='button'
                            >
                              <CopyIcon />
                            </button>
                            <button
                              aria-label={`Show information for ${option.name}`}
                              className='model-menu-info'
                              onClick={(event) => {
                                event.stopPropagation()
                                setInfoOption(option)
                              }}
                              type='button'
                            >
                              <InfoIcon />
                            </button>
                            <button
                              aria-label={isPinned ? `Unpin ${option.name}` : `Pin ${option.name}`}
                              aria-pressed={isPinned}
                              className={`model-menu-star${isPinned ? ' pinned' : ''}`}
                              onClick={(event) => {
                                event.stopPropagation()
                                // Pinning adds a Favorites shortcut; keep the provider
                                // and destination group in view.
                                setExpandedGroups((prev) => {
                                  const next = new Set(prev)
                                  next.add(isPinned ? option.provider : FAVORITES_GROUP_KEY)
                                  return next
                                })
                                togglePin(option.key)
                                searchRef.current?.focus()
                              }}
                              type='button'
                            >
                              ★
                            </button>
                          </span>
                        </div>
                      )
                    })}
                  </div>
                )
              })}
          </div>
        </div>,
        document.body,
      )}
      {infoOption && createPortal(
        <ModelInfoDialog
          onClose={() => setInfoOption(null)}
          option={infoOption}
          raw={models.find((model) =>
            model.provider === infoOption.provider && model.id === infoOption.id
          ) ?? {}}
        />,
        document.body,
      )}
    </>
  )
})

function ModelPricing({ listPrices, option }: { listPrices: ListPriceIndex; option: ModelOption }) {
  const label = modelCostLabel(option, listPrices)
  const parts = label?.kind === 'subscription'
    ? ['Plan', 'Plan']
    : label?.text.replaceAll('$', '').split(' in · ')
  const input = parts?.[0]?.replace(' out', '') ?? '—'
  const output = parts?.[1]?.replace(' out', '') ?? '—'
  const covered = label?.kind === 'covered'
  const price = (value: string) => value === '—' || value === 'Plan' ? value : `$${value}`
  return (
    <>
      <span className={`model-menu-price${covered ? ' covered' : ''}`}>{price(input)}</span>
      <span className={`model-menu-price${covered ? ' covered' : ''}`}>{price(output)}</span>
      <span className='model-menu-context'>
        {option.contextWindow === null ? '—' : formatContextWindow(option.contextWindow)}
      </span>
    </>
  )
}

function ModelInfoDialog(
  { option, raw, onClose }: { option: ModelOption; raw: JsonObject; onClose: () => void },
) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => ref.current?.showModal(), [])
  return (
    <dialog className='model-info-dialog' onClose={onClose} ref={ref}>
      <div className='model-info-heading'>
        <div>
          <span>{providerDisplayName(option.provider)}</span>
          <h2>{option.name}</h2>
          <code>{option.provider} / {option.id}</code>
        </div>
        <button
          aria-label='Close model information'
          autoFocus
          onClick={() => ref.current?.close()}
          type='button'
        >
          ×
        </button>
      </div>
      <pre>{JSON.stringify(raw, null, 2)}</pre>
    </dialog>
  )
}
