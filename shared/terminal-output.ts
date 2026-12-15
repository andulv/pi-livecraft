const headerBytes = 8

/** The big-endian offset is the PTY position after this event, even for a mirror restore. */
export function encodeTerminalFrame(id: number, bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (!Number.isSafeInteger(id) || id < 0 || !bytes.length)
    throw new RangeError('Invalid terminal frame')
  const frame = new Uint8Array(headerBytes + bytes.length)
  new DataView(frame.buffer).setBigUint64(0, BigInt(id))
  frame.set(bytes, headerBytes)
  return frame
}

/** Return a view into the WebSocket message; do not decode text or copy the payload. */
export function decodeTerminalFrame(frame: ArrayBuffer): { id: number; bytes: Uint8Array } | null {
  if (frame.byteLength <= headerBytes) return null
  const id = Number(new DataView(frame).getBigUint64(0))
  if (!Number.isSafeInteger(id)) return null
  return { id, bytes: new Uint8Array(frame, headerBytes) }
}
