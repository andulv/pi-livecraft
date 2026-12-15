import type { ProviderComponentProps } from '../provider-components.ts'
import QwenTokenPlan, { Icon as QwenIcon } from './qwen-token-plan.tsx'

// The Qwen Token Plan quota reading is per account, so every plan variant shows the same component.
export default function QwenTokenPlanIndividualCn(props: ProviderComponentProps) {
  return <QwenTokenPlan {...props} />
}

export function Icon() {
  return <QwenIcon />
}
