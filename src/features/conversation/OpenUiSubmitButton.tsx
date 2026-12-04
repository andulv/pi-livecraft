import { Button as OpenUIButton } from '@openuidev/react-ui/Button'
import {
  ACTION_STEPS,
  useFormName,
  useFormValidation,
  useIsStreaming,
  useTriggerAction,
} from '@openuidev/react-lang'
import { useContext } from 'react'
import { OpenUiSubmitContext } from './openui-submit.ts'

/**
 * The stock Button renderer, plus Livecraft's submit semantics. Mirrors the stock validation and
 * action trigger exactly; adds the send-count badge and the cooldown/lock the host reports.
 */
export function SubmitButton(
  { props }: { props: Record<string, unknown> & { label: string } },
) {
  const triggerAction = useTriggerAction()
  const formName = useFormName()
  const isStreaming = useIsStreaming()
  const formValidation = useFormValidation()
  const submit = useContext(OpenUiSubmitContext)
  const label = props.label
  const action = props.action as
    | { steps?: { type: string; refType?: string }[]; url?: string; context?: unknown }
    | undefined
  const variant = (props.variant as string | undefined) || 'primary'
  const allowResubmit = props.allowResubmit === true
  // Only a button inside a form submits; elsewhere it just stages a draft, so no lock applies.
  const locked = formName && submit ? submit.exhausted(allowResubmit) || submit.cooling : false
  const count = formName && submit ? submit.count : 0
  return (
    <span className='openui-submit-wrap' data-count={count}>
      <OpenUIButton
        buttonType={(props.type as 'normal' | 'destructive' | undefined) ?? 'normal'}
        disabled={isStreaming || locked}
        iconRight={count > 0 ? <SubmitCountBadge count={count} /> : undefined}
        onClick={() => {
          // Validate form for primary buttons before firing the action (as the stock renderer does).
          if (formValidation && variant === 'primary') {
            if (action?.steps) {
              const needsValidation = action.steps.some((step) =>
                step.type === ACTION_STEPS.ToAssistant || step.type === 'custom_action'
                || (step.type === ACTION_STEPS.Run && step.refType === 'mutation')
              )
              if (needsValidation && !formValidation.validateForm()) return
            } else if (!formValidation.validateForm()) return
          }
          triggerAction(label, formName, action as never)
        }}
        size={(props.size as 'extra-small' | 'small' | 'medium' | 'large' | undefined) ?? 'medium'}
        variant={variant as 'primary' | 'secondary' | 'tertiary'}
      >
        {label}
      </OpenUIButton>
    </span>
  )
}

function SubmitCountBadge({ count }: { count: number }) {
  return (
    <span
      aria-label={`sent ${count} ${count === 1 ? 'time' : 'times'}`}
      className='openui-submit-badge'
    >
      {count}
    </span>
  )
}
