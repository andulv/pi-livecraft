import {
  FormNameContext,
  FormValidationContext,
  parseStructuredRules,
  useCreateFormValidation,
  useFormName,
  useFormValidation,
  useIsStreaming,
  useSetDefaultValue,
  useStateField,
} from '@openuidev/react-lang'
import { Buttons } from '@openuidev/react-ui/Buttons'
import { CheckBoxGroup } from '@openuidev/react-ui/CheckBoxGroup'
import { CheckBoxItem } from '@openuidev/react-ui/CheckBoxItem'
import { FormControl, Hint } from '@openuidev/react-ui/FormControl'
import { Input } from '@openuidev/react-ui/Input'
import { Label } from '@openuidev/react-ui/Label'
import { RadioGroup } from '@openuidev/react-ui/RadioGroup'
import { RadioItem } from '@openuidev/react-ui/RadioItem'
import { useEffect, useMemo, type ReactNode } from 'react'
import { SubmitButton } from './OpenUiSubmitButton.tsx'

/** Form name for every `Questions` set; each card renders its own form state. */
const QUESTIONS_FORM = 'questions'
// Every question must be answered; an option or the free text both count.
const REQUIRED = parseStructuredRules({ required: true })

interface QuestionOption {
  value: string
  label: string
  description?: string
  recommended?: boolean
}

/**
 * A self-contained form: the questions plus a submit button that goes through Livecraft's
 * `SubmitButton`, so validation, the send lock and the card's submit target apply unchanged.
 */
export function QuestionsForm(
  { props, renderNode }: {
    props: { questions?: unknown[]; title?: string; submitLabel?: string }
    renderNode: (value: unknown) => ReactNode
  },
) {
  const validation = useCreateFormValidation()
  return (
    <FormValidationContext.Provider value={validation}>
      <FormNameContext.Provider value={QUESTIONS_FORM}>
        <div
          aria-label={props.title || 'Questions'}
          className='openui-questions'
          role='form'
          style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}
        >
          {props.title && <h3 className='openui-questions-title'>{props.title}</h3>}
          {renderNode(props.questions ?? [])}
          <Buttons variant='horizontal'>
            <SubmitButton props={{ label: props.submitLabel || 'Submit', variant: 'primary' }} />
          </Buttons>
        </div>
      </FormNameContext.Provider>
    </FormValidationContext.Provider>
  )
}

/**
 * One required question built from the stock radio, checkbox and input controls. Its form value is
 * the chosen option value (single) or values (multiSelect); free text joins them as one more entry.
 */
export function QuestionField(
  { props }: {
    props: {
      name: string
      question: string
      options?: unknown[]
      multiSelect?: boolean
      allowText?: boolean
    }
  },
) {
  const formName = useFormName()
  const isStreaming = useIsStreaming()
  const validation = useFormValidation()
  const field = useStateField(props.name)
  const options = useMemo(() => questionOptions(props.options), [props.options])
  const multi = props.multiSelect === true
  const recommended = options.filter((option) => option.recommended).map(({ value }) => value)
  const defaultValue = recommended.length === 0
    ? undefined
    : multi
    ? recommended
    : recommended[0]
  useSetDefaultValue({
    formName,
    componentType: 'Question',
    name: props.name,
    existingValue: field.value,
    defaultValue,
  })
  useEffect(() => {
    if (isStreaming || !validation) return
    validation.registerField(field.name, REQUIRED, () => field.value)
    return () => validation.unregisterField(field.name)
  }, [field.name, field.value, isStreaming, validation])

  const current = field.value === undefined ? defaultValue : field.value
  const answers = Array.isArray(current)
    ? current.filter((answer): answer is string => typeof answer === 'string')
    : typeof current === 'string' && current
    ? [current]
    : []
  const known = new Set(options.map(({ value }) => value))
  const selected = answers.filter((answer) => known.has(answer))
  const text = answers.find((answer) => !known.has(answer)) ?? ''

  /** Stores the answer, or nothing when unanswered so the required rule catches it. */
  function update(nextSelected: string[], nextText: string): void {
    const all = nextText ? [...nextSelected, nextText] : nextSelected
    const value = all.length === 0 ? undefined : multi ? all : all[0]
    field.setValue(value)
    validation?.validateField(field.name, value, REQUIRED)
  }

  const error = validation?.errors[field.name]
  const label = (option: QuestionOption) =>
    option.recommended
      ? (
        <>
          {option.label} <span className='openui-question-recommended'>Recommended</span>
        </>
      )
      : option.label
  return (
    <FormControl>
      <Label htmlFor={field.name}>{props.question}</Label>
      {multi
        ? (
          <CheckBoxGroup>
            {options.map((option) => (
              <CheckBoxItem
                checked={selected.includes(option.value)}
                description={option.description ?? ''}
                disabled={isStreaming}
                key={option.value}
                label={label(option)}
                name={option.value}
                onChange={(checked) =>
                  update(
                    checked
                      ? [...selected, option.value]
                      : selected.filter((value) => value !== option.value),
                    text,
                  )}
              />
            ))}
          </CheckBoxGroup>
        )
        : (
          <RadioGroup
            disabled={isStreaming}
            name={field.name}
            onValueChange={(value) => update([value], '')}
            value={selected[0] ?? ''}
          >
            {options.map((option) => (
              <RadioItem
                description={option.description ?? ''}
                key={option.value}
                label={label(option)}
                value={option.value}
              />
            ))}
          </RadioGroup>
        )}
      {props.allowText && (
        <Input
          aria-label={`Other answer: ${props.question}`}
          disabled={isStreaming}
          onChange={(event) => update(multi ? selected : [], event.target.value)}
          placeholder='Other…'
          value={text}
        />
      )}
      {error && <Hint hasError>{error}</Hint>}
    </FormControl>
  )
}

/** Plain strings are shorthand for an option whose value and label are the same text. */
function questionOptions(raw: unknown[] | undefined): QuestionOption[] {
  const options: QuestionOption[] = []
  for (const item of raw ?? []) {
    if (typeof item === 'string') options.push({ value: item, label: item })
    else if (item && typeof item === 'object' && 'props' in item) {
      const props = (item as { props: Partial<QuestionOption> }).props
      if (typeof props.value === 'string' && typeof props.label === 'string')
        options.push({
          value: props.value,
          label: props.label,
          description: props.description,
          recommended: props.recommended,
        })
    }
  }
  return options
}
