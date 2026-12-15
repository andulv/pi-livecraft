import { useEffect, useState } from 'react'
import type { QuotaResetTarget } from '../../../api.ts'
import { useDocumentVisible } from '../../browser/use-document-visible.ts'

/** Redeems banked resets; redemption is irreversible, so it always asks first. */
export function useQuotaReset(
  onReset: (target: QuotaResetTarget) => Promise<{ ok: boolean; error?: string }>,
) {
  const [using, setUsing] = useState<QuotaResetTarget | null>(null)
  const [error, setError] = useState('')

  async function redeem(target: QuotaResetTarget, label: string, count: number): Promise<void> {
    const confirmed = window.confirm(
      `Redeem one ${label} now? The affected usage window returns to 100%${
        count > 1 ? ` and ${count - 1} reset${count - 1 > 1 ? 's' : ''} stay banked` : ''
      }. It cannot be undone.`,
    )
    if (!confirmed) return
    setUsing(target)
    setError('')
    try {
      const result = await onReset(target)
      if (!result.ok && result.error) setError(result.error)
    } finally {
      setUsing(null)
    }
  }

  return { using, error, redeem }
}

/** Updates elapsed-period bars even when quota data is not refreshed; pauses while hidden. */
export function useCurrentTime(): number {
  const [now, setNow] = useState(Date.now)
  const visible = useDocumentVisible()
  useEffect(() => {
    if (!visible) return
    setNow(Date.now())
    const interval = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(interval)
  }, [visible])
  return now
}
