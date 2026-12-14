import { createContext, useContext, useState } from 'react'

/** Per conversation, not global. Only explicit choices survive row eviction; retain no content. */
export const HistoryDisclosures = createContext<Map<string, boolean> | null>(null)
export const HistoryRowKey = createContext<string | null>(null)

export function useHistoryDisclosure(key: string | null) {
  const choices = useContext(HistoryDisclosures)
  const [choice, setChoice] = useState(() => key ? choices?.get(key) : undefined)
  return [choice, (open: boolean) => {
    if (key) choices?.set(key, open)
    setChoice(open)
  }] as const
}
