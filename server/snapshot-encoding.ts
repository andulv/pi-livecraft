import { gzip as gzipCallback } from 'node:zlib'
import { promisify } from 'node:util'

const gzip = promisify(gzipCallback)
/** Below this, compression and decompression cost more than the payload it saves. */
const minimumCompressedBytes = 64 * 1024

export interface EncodedSnapshotJson {
  body: string | Buffer
  byteLength: number
  compressed: boolean
}

/**
 * Serializes one snapshot and, when the caller accepts gzip and it is large enough to matter,
 * compresses it on libuv's worker thread rather than blocking the backend event loop. The browser
 * decompresses transparently; clients without gzip and small deltas keep the existing response.
 */
export async function encodeSnapshotJson(
  value: unknown,
  acceptsGzip: boolean,
): Promise<EncodedSnapshotJson> {
  const body = JSON.stringify(value)
  if (!acceptsGzip || Buffer.byteLength(body) < minimumCompressedBytes) {
    return { body, byteLength: Buffer.byteLength(body), compressed: false }
  }
  const compressed = await gzip(body)
  return { body: compressed, byteLength: compressed.length, compressed: true }
}

/** Parses `Accept-Encoding` as a token list, respecting the explicit `gzip;q=0` exclusion. */
export function acceptsGzip(header: string | string[] | undefined): boolean {
  if (header === undefined) return false
  const value = Array.isArray(header) ? header.join(',') : header
  let wildcard = false
  for (const token of value.toLowerCase().split(',')) {
    const [encoding, ...parameters] = token.trim().split(';')
    const quality = parameters
      .find((parameter) => /^q\s*=/.test(parameter.trim()))
      ?.trim()
      .replace(/^q\s*=\s*/, '')
    const accepted = quality === undefined || Number(quality) !== 0
    if (encoding === 'gzip') return accepted
    if (encoding === '*') wildcard = accepted
  }
  return wildcard
}
