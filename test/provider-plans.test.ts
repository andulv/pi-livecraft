import assert from 'node:assert/strict'
import test from 'node:test'
import type { QuotaSnapshot } from '../shared/types.ts'
import { providerPlanLabel } from '../src/features/providers/quota/quota-plans.ts'

const quotas = {
  plans: {
    openai: { id: 'plus' },
    anthropic: { id: 'claude_pro', detail: 'active' },
    copilot: { id: 'individual_pro', detail: 'plus_yearly_subscriber_quota' },
    glm: { id: 'pro' },
  },
} as unknown as QuotaSnapshot

test('words each provider plan for the card heading', () => {
  assert.deepEqual(providerPlanLabel('openai-codex', quotas), {
    short: 'Plus',
    title: 'ChatGPT Plus (plan_type: plus)',
  })
  assert.deepEqual(providerPlanLabel('anthropic', quotas), {
    short: 'Pro',
    title: 'Claude Pro (organization type: claude_pro)',
  })
  assert.deepEqual(providerPlanLabel('github-copilot', quotas), {
    short: 'Pro+',
    title: 'GitHub Copilot Pro+ · yearly (plan: individual_pro, SKU: plus_yearly_subscriber_quota)',
  })
  assert.equal(providerPlanLabel('zai', quotas)?.short, 'Pro')
  assert.equal(providerPlanLabel('openrouter', quotas), undefined)
  assert.equal(providerPlanLabel('anthropic', null), undefined)
})

test('names an inactive Claude subscription and falls back to the provider spelling', () => {
  const other = {
    plans: {
      anthropic: { id: 'claude_max', detail: 'past_due' },
      copilot: { id: 'individual' },
      openai: { id: 'team_plus' },
    },
  } as unknown as QuotaSnapshot
  assert.equal(
    providerPlanLabel('anthropic', other)?.title,
    'Claude Max · Past Due (organization type: claude_max)',
  )
  assert.equal(providerPlanLabel('github-copilot', other)?.short, 'Pro')
  assert.equal(providerPlanLabel('openai-codex', other)?.short, 'Team Plus')
})
