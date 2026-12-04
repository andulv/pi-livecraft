import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import type {
  ConversationView,
  DetailViewPreset,
  ReasoningView,
  TurnView,
} from '../../conversation/message-display.ts'
import { detailPresetFromViews, detailPresetViews } from '../../conversation/message-display.ts'

const PANEL_ESTIMATED_HEIGHT = 210
const PANEL_WIDTH = 264

/** Rows shown at the top of the panel; `custom` selects itself and changes no values. */
const detailPresets: {
  key: DetailViewPreset
  label: string
  hint: string
  title: string
}[] = [
  {
    key: 'full',
    label: 'Full',
    hint: 'Everything visible',
    title: 'Full: tools shown, reasoning expanded, turn footers shown',
  },
  {
    key: 'medium',
    label: 'Medium',
    hint: 'Tools, reasoning on demand',
    title: 'Medium: tools shown, reasoning collapsed, response-only turn footers',
  },
  {
    key: 'minimal',
    label: 'Minimal',
    hint: 'Assistant text only',
    title: 'Minimal: tools, reasoning, and turn footers hidden',
  },
  {
    key: 'custom',
    label: 'Custom',
    hint: 'Fine-tune below',
    title: 'Custom: adjust tools, reasoning, and turns below',
  },
]

/** One fine-grained display row inside the panel. */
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

/** Sliders pictogram for the trigger, consistent with the composer select icons. */
function DetailIcon() {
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
 * Chat detail dropdown: the trigger shows the active preset (or custom), and one panel lists the
 * presets above the individual tool, reasoning, and turn policies. Picking a preset updates the
 * rows below; editing a row lights the custom row, because the combination matches no preset.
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
  const menuRef = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)

  const applyPreset = useCallback((target: Exclude<DetailViewPreset, 'custom'>) => {
    const views = detailPresetViews[target]
    onConversationViewChange(views.conversationView)
    onReasoningViewChange(views.reasoningView)
    onTurnViewChange(views.turnView)
  }, [onConversationViewChange, onReasoningViewChange, onTurnViewChange])

  const close = useCallback(() => {
    setOpen(false)
    triggerRef.current?.focus()
  }, [])

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (open && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }, [close, open])

  // Anchor the panel to the trigger, flipping above when space below is tight.
  useLayoutEffect(() => {
    if (!open) return
    const trigger = triggerRef.current
    if (!trigger) return
    const place = () => {
      const rect = trigger.getBoundingClientRect()
      const below = rect.bottom + 6
      const openBelow = below + PANEL_ESTIMATED_HEIGHT <= window.innerHeight
        || rect.top < PANEL_ESTIMATED_HEIGHT
      setPosition({
        top: openBelow ? below : Math.max(8, rect.top - 6 - PANEL_ESTIMATED_HEIGHT),
        left: Math.min(
          Math.max(12, rect.left),
          window.innerWidth - PANEL_WIDTH - 12,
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

  // Close when a pointer or focus moves outside the trigger and panel.
  useEffect(() => {
    if (!open) return
    const isInside = (target: EventTarget | null) =>
      target instanceof Node
      && (triggerRef.current?.contains(target) === true
        || menuRef.current?.contains(target) === true)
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

  return (
    <div className='chat-detail'>
      <button
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        aria-haspopup='dialog'
        aria-label='Chat detail level'
        className='chat-detail-trigger'
        onClick={() => setOpen((current) => !current)}
        onKeyDown={onKeyDown}
        ref={triggerRef}
        title='Chat detail: choose a preset or fine-tune tools, reasoning, and turns'
        type='button'
      >
        <DetailIcon />
        {detailPresets.find(({ key }) => key === preset)?.label}
      </button>
      {open && position && createPortal(
        <div
          aria-label='Chat detail'
          className='chat-detail-menu'
          id={menuId}
          onKeyDown={onKeyDown}
          ref={menuRef}
          role='dialog'
          style={{
            top: `${position.top}px`,
            left: `${position.left}px`,
            width: `${PANEL_WIDTH}px`,
          }}
        >
          <div aria-label='Presets' className='chat-detail-presets' role='group'>
            {detailPresets.map(({ key, label, hint, title }) => (
              <button
                aria-pressed={preset === key}
                className='chat-detail-preset'
                key={key}
                onClick={() => {
                  if (key !== 'custom') applyPreset(key)
                }}
                title={title}
                type='button'
              >
                <span className='chat-detail-preset-label'>{label}</span>
                <span className='chat-detail-preset-hint'>{hint}</span>
                {preset === key && (
                  <span aria-hidden='true' className='chat-detail-preset-check'>✓</span>
                )}
              </button>
            ))}
          </div>
          <div className='chat-detail-rows'>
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
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
})
