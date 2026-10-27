import { useCallback, useState } from 'react'

/** Copy-to-clipboard feedback and its own error slot, shared by the copy buttons. */
export function useCopyFeedback(resetMs = 1_500): {
  copiedKey: string | null
  copyError: string | null
  copy: (key: string, value: string | undefined) => void
} {
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [copyError, setCopyError] = useState<string | null>(null)
  const copy = useCallback((key: string, value: string | undefined): void => {
    if (!value) {
      setCopyError('There is nothing to copy yet.')
      return
    }
    void navigator.clipboard.writeText(value).then(() => {
      setCopyError(null)
      setCopiedKey(key)
      window.setTimeout(
        () => setCopiedKey((current) => (current === key ? null : current)),
        resetMs,
      )
    }, () => setCopyError('Could not copy this value.'))
  }, [resetMs])
  return { copiedKey, copy, copyError }
}
