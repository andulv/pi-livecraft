import { isObject } from './is-object.ts'

/**
 * An image part of a Pi message or tool result. Pi stores the image inline as base64 `data`; the
 * backend replaces that with `imageRef`, the SHA-256 of the data, served by `GET /api/images/:hash`.
 * Snapshots and events therefore carry a reference, and the browser fetches an image only when it
 * is shown. A part with `data` is still valid: the composer's own attachments are never replaced.
 */
export interface SessionImagePart {
  type: 'image'
  mimeType: string
  data?: string
  imageRef?: string
}

/**
 * Image types the conversation renders. SVG is excluded: served from this origin, an SVG opened
 * directly would run its script in the application's context.
 */
export const renderableImageTypes: ReadonlySet<string> = new Set([
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
])

export const imageRefPattern = /^[0-9a-f]{64}$/

/** True for an image part the conversation can render, inline or by reference. */
export function isSessionImagePart(value: unknown): value is SessionImagePart {
  return isObject(value) && value.type === 'image' && typeof value.mimeType === 'string'
    && renderableImageTypes.has(value.mimeType)
    && (typeof value.data === 'string'
      || (typeof value.imageRef === 'string' && imageRefPattern.test(value.imageRef)))
}
