import { createHash } from 'node:crypto'
import { renderableImageTypes } from '../shared/session-image.ts'

/**
 * Larger than the conversation `SessionHistoryCache` retains (96 MiB), so an image that a retained
 * history refers to is still held when a browser asks for it.
 */
const defaultMaxBytes = 512 * 1024 * 1024
/** Message content is shallow; the bound only stops a pathological payload. */
const maxDepth = 64

export interface StoredImage {
  mimeType: string
  bytes: Buffer
}

/**
 * The images of Pi sessions, held once each by the SHA-256 of their base64 data and served by
 * `GET /api/images/:hash`. A browser-heavy session can be three quarters screenshots; keeping them
 * here instead of inside every snapshot and event cut what a tab downloads and parses to the text.
 * Images are kept decoded, a quarter smaller than their base64. Images referenced by a retained
 * conversation are pinned and cannot be dropped; other images are LRU. The byte bound is a soft
 * cap only while retained histories pin more than that amount. A backend restart clears the store
 * and the history cache together, so the next snapshot refills both from Pi.
 */
export class SessionImageStore {
  readonly #maxBytes: number
  readonly #images = new Map<string, StoredImage>()
  readonly #pins = new Map<string, number>()
  readonly #sessionPins = new Map<string, Set<string>>()
  #bytes = 0

  constructor(options: { maxBytes?: number } = {}) {
    this.#maxBytes = options.maxBytes ?? defaultMaxBytes
  }

  /** Stores base64 image data and returns its reference, or `undefined` when it is not stored. */
  put(data: string, mimeType: string): string | undefined {
    if (!renderableImageTypes.has(mimeType)) return undefined
    const bytes = Buffer.from(data, 'base64')
    if (bytes.length === 0 || bytes.length > this.#maxBytes) return undefined
    // Include the MIME type in the hash: the same bytes served under a different declared type
    // must have a separate immutable response.
    const imageRef = createHash('sha256').update(mimeType).update('\0').update(bytes).digest('hex')
    const existing = this.#images.get(imageRef)
    if (existing) {
      this.#touch(imageRef, existing)
      return imageRef
    }
    this.#images.set(imageRef, { mimeType, bytes })
    this.#bytes += bytes.length
    // A just-arrived image survives long enough for the caller to pin its history; otherwise a
    // session that is right below the cap could receive a valid reference to the image that put()
    // evicted immediately. The next get/put can evict it once it remains unpinned.
    this.#evict(imageRef)
    return imageRef
  }

  get(imageRef: string): StoredImage | undefined {
    const image = this.#images.get(imageRef)
    if (image) this.#touch(imageRef, image)
    return image
  }

  get bytes(): number {
    return this.#bytes
  }

  /** Pins images referenced by a retained history, or replaces that history's previous pins. */
  replacePins(sessionId: string, value: unknown): void {
    const previous = this.#sessionPins.get(sessionId) ?? new Set<string>()
    const next = imageRefs(value)
    for (const imageRef of previous) {
      if (next.has(imageRef)) continue
      const pinned = (this.#pins.get(imageRef) ?? 1) - 1
      if (pinned <= 0) this.#pins.delete(imageRef)
      else this.#pins.set(imageRef, pinned)
    }
    for (const imageRef of next) {
      if (previous.has(imageRef)) continue
      this.#pins.set(imageRef, (this.#pins.get(imageRef) ?? 0) + 1)
    }
    if (next.size === 0) this.#sessionPins.delete(sessionId)
    else this.#sessionPins.set(sessionId, next)
    this.#evict()
  }

  /** Releases one history's pins. */
  releasePins(sessionId: string): void {
    const previous = this.#sessionPins.get(sessionId)
    if (!previous) return
    this.#sessionPins.delete(sessionId)
    for (const imageRef of previous) {
      const pinned = (this.#pins.get(imageRef) ?? 1) - 1
      if (pinned <= 0) this.#pins.delete(imageRef)
      else this.#pins.set(imageRef, pinned)
    }
    this.#evict()
  }

  clearPins(): void {
    this.#sessionPins.clear()
    this.#pins.clear()
    this.#evict()
  }

  #touch(imageRef: string, image: StoredImage): void {
    this.#images.delete(imageRef)
    this.#images.set(imageRef, image)
  }

  #evict(protect?: string): void {
    while (this.#bytes > this.#maxBytes) {
      const oldest = [...this.#images.entries()].find(
        ([imageRef]) => imageRef !== protect && !this.#pins.has(imageRef),
      )
      if (oldest === undefined) return // retained histories may keep the store above its soft cap
      this.#images.delete(oldest[0])
      this.#bytes -= oldest[1].bytes.length
    }
  }
}

/**
 * Returns `value` with every inline image moved into `store` and replaced by its reference. Only
 * the objects on the way to an image are copied; everything else, and `value` itself when it holds
 * no image, is returned as is.
 */
export function externalizeImages<T>(value: T, store: SessionImageStore): T {
  return replaceImages(value, store, 0) as T
}

function replaceImages(value: unknown, store: SessionImageStore, depth: number): unknown {
  if (typeof value !== 'object' || value === null || depth > maxDepth) return value
  if (Array.isArray(value)) {
    let copy: unknown[] | undefined
    for (let index = 0; index < value.length; index += 1) {
      const next = replaceImages(value[index], store, depth + 1)
      if (next === value[index]) continue
      copy ??= [...value]
      copy[index] = next
    }
    return copy ?? value
  }
  const object = value as Record<string, unknown>
  if (
    object.type === 'image' && typeof object.data === 'string'
    && typeof object.mimeType === 'string'
  ) {
    const imageRef = store.put(object.data, object.mimeType)
    if (imageRef === undefined) return value
    const { data: _data, ...rest } = object
    return { ...rest, imageRef }
  }
  let copy: Record<string, unknown> | undefined
  for (const [key, child] of Object.entries(object)) {
    const next = replaceImages(child, store, depth + 1)
    if (next === child) continue
    copy ??= { ...object }
    copy[key] = next
  }
  return copy ?? value
}

/** Collects image references from arbitrary nested RPC data without retaining its payload. */
function imageRefs(value: unknown, depth = 0, found = new Set<string>()): Set<string> {
  if (typeof value !== 'object' || value === null || depth > maxDepth) return found
  if (Array.isArray(value)) {
    for (const child of value) imageRefs(child, depth + 1, found)
    return found
  }
  const object = value as Record<string, unknown>
  if (typeof object.imageRef === 'string' && /^[0-9a-f]{64}$/.test(object.imageRef))
    found.add(object.imageRef)
  for (const child of Object.values(object)) imageRefs(child, depth + 1, found)
  return found
}
