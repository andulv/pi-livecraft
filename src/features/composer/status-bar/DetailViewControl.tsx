import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import type {
  ConversationView,
  DetailViewPreset,
  ReasoningView,
  TurnView,
} from '../../conversation/message-display.ts'
import { detailPresetFromViews, detailPresetViews } from '../../conversation/message-display.ts'

const POPOVER_ESTIMATED_HEIGHT = 132
const POPOVER_WIDTH = 264

const presetDescriptions: Record<Exclude<DetailViewPreset, 'custom'>, string> = {
  full: 'Full: tools shown, reasoning expanded, turn footers shown',
  medium: 'Medium: tools shown, reasoning collapsed, response-only turn footers',
  minimal: 'Minimal: tools, reasoning, and turn footers hidden',
}

/** One fine-grained display row inside the custom popover. */
function DetailRow<V extends string>({ label, value, options, onChange }: {
  label: string
  value: V
  options: { label: string; value: V }[]
  onChange: (value: V) => void
}) {
  return (
    <div className='chat-detail-row'>
      <span className='chat-detail-row-label'>{label}</span>
      <span className='chat-detail-choices' role='group' aria-label={label}>
        {options.map((option) => (
          <button
            aria-pressed={option.value === value}
            className='chat-detail-choice'
            key={option.value}
            onClick={() => onChange(option.value)}
            title={option.label}
            type='button'
          >
            {option.label}
          </button>
        ))}
      </span>
    </div>
  )
}

/** Sliders pictogram for the custom segment, consistent with the composer select icons. */
function CustomIcon() {
  return (
    <svg aria-hidden='true' className='chat-detail-icon' viewBox='0 0 16 16'>
      <path
        d='M2.5 4.5h11M2.5 8h11M2.5 11.5h11'
        fill='none'
        stroke='currentColor'
        strokeLinecap='round'
        strokeWidth='1.4'
      />
      <circle
        cx='6'
        cy='4.5'
        fill='var(--surface)'
        r='1.7'
        stroke='currentColor'
        strokeWidth='1.3'
      />
      <circle
        cx='10.2'
        cy='8'
        fill='var(--surface)'
        r='1.7'
        stroke='currentColor'
        strokeWidth='1.3'
      />
      <circle
        cx='4.8'
        cy='11.5'
        fill='var(--surface)'
        r='1.7'
        stroke='currentColor'
        strokeWidth='1.3'
      />
    </svg>
  )
}

/**
 * Compact chat detail control: preset segments apply the tool, reasoning, and turn display
 * policies in one click; the custom segment opens a popover with the individual policies and
 * lights up whenever the current combination matches no preset.
 */
export const DetailViewControl = memo(function DetailViewControl(
  {
    conversationView,
    reasoningView,
    turnView,
    onConversationViewChange,
    onReasoningViewChange,
    onTurnViewChange,
  }: {
    conversationView: ConversationView
    reasoningView: ReasoningView
    turnView: TurnView
    onConversationViewChange: (view: ConversationView) => void
    onReasoningViewChange: (view: ReasoningView) => void
    onTurnViewChange: (view: TurnView) => void
  },
) {
  const preset = detailPresetFromViews(conversationView, reasoningView, turnView)
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const popoverId = useId()
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)

  const applyPreset = useCallback((target: Exclude<DetailViewPreset, 'custom'>) => {
    const views = detailPresetViews[target]
    setOpen(false)
    onConversationViewChange(views.conversationView)
    onReasoningViewChange(views.reasoningView)
    onTurnViewChange(views.turnView)
  }, [onConversationViewChange, onReasoningViewChange, onTurnViewChange])

  // Anchor the popover to the custom segment, flipping above when space below is tight.
  useLayoutEffect(() => {
    if (!open) return
    const trigger = triggerRef.current
    if (!trigger) return
    const place = () => {
      const rect = trigger.getBoundingClientRect()
      const below = rect.bottom + 6
      const openBelow = below + POPOVER_ESTIMATED_HEIGHT <= window.innerHeight
        || rect.top < POPOVER_ESTIMATED_HEIGHT
      setPosition({
        top: openBelow ? below : Math.max(8, rect.top - 6 - POPOVER_ESTIMATED_HEIGHT),
        left: Math.min(
          Math.max(12, rect.right - POPOVER_WIDTH),
          window.innerWidth - POPOVER_WIDTH - 12,
        ),
      })
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open])

  useEffect(() => {
    if (open) return
    setPosition(null)
  }, [open])

  // Close when a pointer or focus moves outside the trigger and popover.
  useEffect(() => {
    if (!open) return
    const isInside = (target: EventTarget | null) =>
      target instanceof Node
      && (triggerRef.current?.contains(target) === true
        || popoverRef.current?.contains(target) === true)
    const onPointerDown = (event: PointerEvent) => {
      if (!isInside(event.target)) setOpen(false)
    }
    const onFocusIn = (event: FocusEvent) => {
      if (!isInside(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('focusin', onFocusIn)
    }
  }, [open])

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (open && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus()
    }
  }, [open])

  const segments: { key: DetailViewPreset; label?: string; title: string; onPress: () => void }[] =
    [
      {
        key: 'full',
        label: 'Full',
        title: presetDescriptions.full,
        onPress: () => applyPreset('full'),
      },
      {
        key: 'medium',
        label: 'Medium',
        title: presetDescriptions.medium,
        onPress: () => applyPreset('medium'),
      },
      {
        key: 'minimal',
        label: 'Minimal',
        title: presetDescriptions.minimal,
        onPress: () => applyPreset('minimal'),
      },
      {
        key: 'custom',
        title: 'Custom: adjust tools, reasoning, and turns individually',
        onPress: () => setOpen((current) => !current),
      },
    ]

  let popover: ReactNode = null
  if (open && position) {
    popover = createPortal(
      <div
        aria-label='Custom chat detail'
        className='chat-detail-popover'
        id={popoverId}
        onKeyDown={onKeyDown}
        ref={popoverRef}
        role='dialog'
        style={{ top: `${position.top}px`, left: `${position.left}px` }}
      >
        <DetailRow
          label='Tools'
          onChange={onConversationViewChange}
          options={[
            { label: 'Show', value: 'show' },
            { label: 'Hide', value: 'hide' },
          ]}
          value={conversationView}
        />
        <DetailRow
          label='Reasoning'
          onChange={onReasoningViewChange}
          options={[
            { label: 'Expanded', value: 'expanded' },
            { label: 'Live', value: 'live' },
            { label: 'Collapsed', value: 'collapsed' },
            { label: 'Hidden', value: 'hidden' },
          ]}
          value={reasoningView}
        />
        <DetailRow
          label='Turns'
          onChange={onTurnViewChange}
          options={[
            { label: 'Show', value: 'show' },
            { label: 'Responses', value: 'responses' },
            { label: 'Hide', value: 'hide' },
          ]}
          value={turnView}
        />
      </div>,
      document.body,
    )
  }

  return (
    <div className='chat-detail'>
      {segments.map((segment) => (
        <button
          aria-controls={segment.key === 'custom' && open ? popoverId : undefined}
          aria-expanded={segment.key === 'custom' ? open : undefined}
          aria-haspopup={segment.key === 'custom' ? 'dialog' : undefined}
          aria-pressed={preset === segment.key}
          className='chat-detail-segment'
          key={segment.key}
          onClick={segment.onPress}
          ref={segment.key === 'custom' ? triggerRef : undefined}
          title={segment.title}
          type='button'
        >
          {segment.label}
          {segment.key === 'custom' && <CustomIcon />}
        </button>
      ))}
      {popover}
    </div>
  )
})
