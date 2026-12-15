import type { QuotaPlan, QuotaSnapshot } from '../../../../shared/types.ts'

/** A plan as the card heading shows it: a short chip word and a full hover description. */
export interface PlanLabel {
  short: string
  title: string
}

/**
 * The plan a provider reported for a Pi provider id, worded for the card heading. Only values
 * seen from each provider are mapped; anything else falls back to the provider's own spelling.
 */
export function providerPlanLabel(
  providerId: string,
  quotas: QuotaSnapshot | null,
): PlanLabel | undefined {
  const plans = quotas?.plans
  if (!plans) return undefined
  if (providerId === 'openai-codex' && plans.openai) return chatGptPlan(plans.openai)
  if (providerId === 'anthropic' && plans.anthropic) return claudePlan(plans.anthropic)
  if (providerId === 'github-copilot' && plans.copilot) return copilotPlan(plans.copilot)
  if (providerId === 'zai' && plans.glm) return glmPlan(plans.glm)
  return undefined
}

/** ChatGPT reports `plan_type`, such as `plus`, `pro`, or `team`. */
function chatGptPlan(plan: QuotaPlan): PlanLabel {
  const short = words(plan.id)
  return { short, title: `ChatGPT ${short} (plan_type: ${plan.id})` }
}

/** Claude reports the organization type, such as `claude_pro` or `claude_max`. */
function claudePlan(plan: QuotaPlan): PlanLabel {
  const short = words(plan.id.replace(/^claude_/, ''))
  const status = plan.detail && plan.detail !== 'active' ? ` · ${words(plan.detail)}` : ''
  return { short, title: `Claude ${short}${status} (organization type: ${plan.id})` }
}

/**
 * Copilot reports `copilot_plan` and an access SKU. A `plus_` SKU is Copilot Pro+, which reports
 * the plan `individual_pro`; the SKU also says whether billing is yearly or monthly.
 */
function copilotPlan(plan: QuotaPlan): PlanLabel {
  const sku = plan.detail ?? ''
  const short = sku.startsWith('plus_')
    ? 'Pro+'
    : sku.startsWith('free')
    ? 'Free'
    : ({
      individual: 'Pro',
      individual_pro: 'Pro+',
      business: 'Business',
      enterprise: 'Enterprise',
    } as Record<string, string>)[plan.id] ?? words(plan.id)
  const billing = sku.includes('yearly') ? ' · yearly' : sku.includes('monthly') ? ' · monthly' : ''
  return {
    short,
    title: `GitHub Copilot ${short}${billing} (plan: ${plan.id}${sku ? `, SKU: ${sku}` : ''})`,
  }
}

/** Z.AI reports the GLM Coding Plan level, such as `lite`, `pro`, or `max`. */
function glmPlan(plan: QuotaPlan): PlanLabel {
  const short = words(plan.id)
  return { short, title: `GLM Coding Plan ${short} (level: ${plan.id})` }
}

/** `claude_team` → `Team`, `plus` → `Plus`. */
function words(id: string): string {
  return id
    .split(/[_-]+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(' ')
}
