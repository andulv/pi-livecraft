/** React's development performance tracks leave User Timing measures (including
 * changed props) in the page timeline. Delivery to an observer doesn't consume them.
 * Clear only React track names in batches, without inspecting or retaining props. */
export function observeReactMeasures(): () => void {
  if (!globalThis.PerformanceObserver?.supportedEntryTypes.includes('measure')) return () => {}

  const names = new Set<string>()
  let count = 0
  const clear = () => {
    for (const name of names) performance.clearMeasures(name)
    names.clear()
    count = 0
  }
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      const track = (entry as PerformanceMeasure).detail?.devtools
      if (track?.track !== 'Components ⚛' && track?.trackGroup !== 'Scheduler ⚛') continue
      names.add(entry.name)
      count++
    }
    if (count >= 256) clear()
  })
  observer.observe({ type: 'measure', buffered: true })
  return () => {
    observer.disconnect()
    clear()
  }
}
