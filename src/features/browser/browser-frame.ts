/** Firefox can reject decode() with EncodingError even when the new JPEG has
 * already loaded. Retry that same request once, never a replacement frame. Only
 * a successful decode can return credit; a real failure still closes the stream. */
export async function decodeBrowserFrame(image: HTMLImageElement, src: string): Promise<void> {
  image.src = src
  try {
    await image.decode()
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'EncodingError' || image.src !== src) {
      throw error
    }
    await image.decode()
  }
}
