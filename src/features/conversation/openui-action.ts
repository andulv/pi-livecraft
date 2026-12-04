import type { ActionEvent } from '@openuidev/react-lang'

/** A stored field value: the renderer wraps inputs as `{ value, componentType }`; some controls store bare values. */
function fieldValue(raw: unknown): string {
  const value = raw && typeof raw === 'object' && 'value' in raw
    ? (raw as { value: unknown }).value
    : raw
  if (Array.isArray(value)) return value.join(', ')
  if (value && typeof value === 'object') return JSON.stringify(value)
  return String(value ?? '')
}

/**
 * Turn a stock OpenUI action into the user's next message.
 * A form's button submits: the label leads, then each field the reader set, so the model sees exactly
 * what was chosen. A button outside a form carries only its label (it owns no fields).
 */
export function messageFromAction(event: ActionEvent): string {
  const label = event.humanFriendlyMessage?.trim() || 'Continue'
  const formName = event.formName
  const fields = formName ? event.formState?.[formName] : undefined
  if (!fields || typeof fields !== 'object') return label
  const lines = Object.entries(fields).map(([name, raw]) => `${name}: ${fieldValue(raw)}`)
  return [label, ...lines].join('\n')
}
