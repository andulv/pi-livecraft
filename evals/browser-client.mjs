// Loaded only by bench:browser:live in a disposable Chromium. Exercise the production
// client and image decoder; reading one pixel is a benchmark probe, not a paint signal.
import { subscribeBrowserEvents } from '../src/api.ts'
import { decodeBrowserFrame } from '../src/features/browser/browser-frame.ts'
import { maxima, workload } from '../src/features/diagnostics/workload.ts'

const target = { workspacePath: '/', browserId: location.pathname.slice(1), pageId: 'fixture' }
const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
const image = document.querySelector('img')
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
let green = false
let decoded = 0
let sentAt
const latencies = []
const viewer = subscribeBrowserEvents(target, {
  async onFrame(src, ack) {
    try {
      await decodeBrowserFrame(image, src)
    } catch {
      ack(false)
      return
    }
    if (!ack()) return
    decoded++
    if (sentAt === undefined) return
    pixel.drawImage(image, 0, 0, 1, 1, 0, 0, 1, 1)
    const next = pixel.getImageData(0, 0, 1, 1).data[1] > 128
    if (next !== green) {
      green = next
      latencies.push(performance.now() - sentAt)
      sentAt = undefined
    }
  },
})

async function until(predicate) {
  const start = performance.now()
  while (!predicate()) {
    if (performance.now() - start > 5000)
      throw new Error('Timed out waiting for decoded fixture pixels')
    await wait(10)
  }
}

// A sibling typing probe is a host-thread control, not the actual Livecraft composer.
const typing = { static: [], animated: [] }
let phase = 'static'
window.ready = until(() => decoded > 0)
document.querySelector('textarea').onkeydown = event => {
  const samples = typing[phase]
  requestAnimationFrame(() => samples.push(performance.now() - event.timeStamp))
}
window.measure = async () => {
  const staticFrames = decoded - 1
  phase = 'animated'
  const started = performance.now()
  const initial = decoded
  const initialBytes = workload.browserBytes
  for (let i = 0; i < 12; i++) {
    sentAt = performance.now()
    for (const type of ['mousePressed', 'mouseReleased']) {
      viewer.sendInput({ type, x: 10, y: 10, button: 'left', clickCount: 1, modifiers: 0 })
    }
    await until(() => sentAt === undefined)
    // Don't phase-lock clicks to the capture interval being tested.
    await wait(95 + (i * 47) % 130)
  }
  const elapsed = performance.now() - started
  const animatedFps = (decoded - initial) * 1000 / elapsed
  const animatedBytesPerSecond = (workload.browserBytes - initialBytes) * 1000 / elapsed
  // The fixture keeps scrolling without input. Exclude the transition back to passive capture.
  await wait(1000)
  const idleStart = performance.now()
  const passive = decoded
  await wait(1000)
  const passiveFps = (decoded - passive) * 1000 / (performance.now() - idleStart)
  viewer.dispose()
  const browser = Object.fromEntries(
    Object
      .entries({ ...workload, ...maxima })
      .filter(([key]) => key.startsWith('browser')),
  )
  return {
    staticFrames,
    animatedFps,
    animatedBytesPerSecond,
    passiveFps,
    latencies,
    typing,
    ...browser,
  }
}
