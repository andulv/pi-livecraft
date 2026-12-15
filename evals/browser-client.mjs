// Loaded only by bench:browser:live in a disposable Chromium. Exercise the production
// client and image decoder; reading one pixel is a benchmark probe, not a paint signal.
import { sendBrowserInput, subscribeBrowserEvents } from '../src/api.ts'
import { maxima, workload } from '../src/features/diagnostics/workload.ts'

const target = { workspacePath: '/', browserId: location.pathname.slice(1), pageId: 'fixture' }
const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
const image = document.querySelector('img')
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
let green = false
let decoded = 0
let sentAt
const latencies = []
const unsubscribe = subscribeBrowserEvents(target, {
  async onFrame(src, ack) {
    image.src = src
    try {
      await image.decode()
    } catch {
      ack(false)
      return
    }
    ack()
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
  for (let i = 0; i < 12; i++) {
    sentAt = performance.now()
    for (const type of ['mousePressed', 'mouseReleased']) {
      sendBrowserInput(target, { type, x: 10, y: 10, button: 'left', clickCount: 1, modifiers: 0 })
    }
    await until(() => sentAt === undefined)
    await wait(150)
  }
  const elapsed = performance.now() - started
  unsubscribe()
  const browser = Object.fromEntries(
    Object
      .entries({ ...workload, ...maxima })
      .filter(([key]) => key.startsWith('browser')),
  )
  return {
    staticFrames,
    animatedFps: (decoded - initial) * 1000 / elapsed,
    latencies,
    typing,
    ...browser,
  }
}
