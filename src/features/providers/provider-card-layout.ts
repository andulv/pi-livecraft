/**
 * The user's arrangement of provider cards: their order and which cards are collapsed. Stored in
 * `localStorage` under one key; a missing or malformed value falls back to the default layout.
 */
export interface ProviderCardLayout {
  /** Provider ids in the user's order; ids not listed keep their default order after these. */
  order: string[]
  collapsed: string[]
}

export const PROVIDER_CARD_LAYOUT_KEY = 'pi-livecraft.provider-cards'

const maxIds = 200

export function parseProviderCardLayout(raw: string | null): ProviderCardLayout {
  try {
    const value: unknown = raw === null ? null : JSON.parse(raw)
    if (typeof value !== 'object' || value === null) return { order: [], collapsed: [] }
    const record = value as Record<string, unknown>
    return { order: idList(record.order), collapsed: idList(record.collapsed) }
  } catch {
    return { order: [], collapsed: [] }
  }
}

function idList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length <= 80))]
    .slice(0, maxIds)
}

/** Saved ids first in their saved order, then every other card in its incoming order. */
export function orderProviderCards<T extends { id: string }>(
  cards: readonly T[],
  order: readonly string[],
): T[] {
  const rank = new Map(order.map((id, index) => [id, index]))
  return cards
    .map((card, index) => ({ card, index, rank: rank.get(card.id) }))
    .sort((left, right) =>
      left.rank !== undefined && right.rank !== undefined
        ? left.rank - right.rank
        : left.rank !== undefined
        ? -1
        : right.rank !== undefined
        ? 1
        : left.index - right.index
    )
    .map(({ card }) => card)
}

/**
 * Moves `id` to sit before `targetId` (or after it when `after`) within the visible order and
 * returns the full id order to save. Ids the user saved for providers not shown now keep their
 * relative place at the end, so a temporarily missing provider does not lose its position.
 */
export function moveProviderCard(
  visible: readonly string[],
  saved: readonly string[],
  id: string,
  targetId: string,
  after: boolean,
): string[] {
  if (id === targetId) return [...visible, ...saved.filter((other) => !visible.includes(other))]
  const without = visible.filter((other) => other !== id)
  const targetIndex = without.indexOf(targetId)
  if (targetIndex < 0 || !visible.includes(id)) {
    return [...visible, ...saved.filter((other) => !visible.includes(other))]
  }
  without.splice(after ? targetIndex + 1 : targetIndex, 0, id)
  return [...without, ...saved.filter((other) => !visible.includes(other))]
}
