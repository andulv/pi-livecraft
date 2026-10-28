/**
 * Preview classification shared by the browser and the backend raw-file route.
 * The backend is authoritative: `GET /api/files/raw` serves only the MIME types
 * below, classified from the resolved path's final extension, never from a
 * client-provided MIME type. SVG and HTML stay on the text endpoint so they are
 * never returned as a same-origin executable document; `.reladraw` files stay
 * on the text endpoint too, with their rendered SVG served as text by
 * `/api/files/diagram`.
 */

/** Lowercase extension to MIME type for media served by `GET /api/files/raw`. */
export const rawPreviewMimeTypes: Readonly<Record<string, string>> = Object.freeze({
  aac: 'audio/aac',
  avif: 'image/avif',
  bmp: 'image/bmp',
  flac: 'audio/flac',
  gif: 'image/gif',
  ico: 'image/vnd.microsoft.icon',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  m4a: 'audio/mp4',
  m4v: 'video/mp4',
  mkv: 'video/x-matroska',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  oga: 'audio/ogg',
  ogg: 'audio/ogg',
  ogv: 'video/ogg',
  opus: 'audio/ogg',
  pdf: 'application/pdf',
  png: 'image/png',
  wav: 'audio/wav',
  wave: 'audio/wav',
  webm: 'video/webm',
  webp: 'image/webp',
})

/** How the file pane renders a workspace file. */
export type WorkspaceFilePreviewKind =
  | 'markdown'
  | 'html'
  | 'svg'
  | 'diagram'
  | 'image'
  | 'pdf'
  | 'audio'
  | 'video'
  | 'text'

/** Classifies a path by its lowercase final extension. */
export function classifyWorkspaceFilePreview(path: string): WorkspaceFilePreviewKind {
  const extension = path.split(/[\\/]/).at(-1)?.split('.').at(-1)?.toLowerCase() ?? ''
  if (extension === 'md' || extension === 'markdown') return 'markdown'
  if (extension === 'html' || extension === 'htm') return 'html'
  if (extension === 'svg') return 'svg'
  if (extension === 'reladraw') return 'diagram'
  const mimeType = rawPreviewMimeTypes[extension]
  if (mimeType === 'application/pdf') return 'pdf'
  if (mimeType !== undefined && mimeType.startsWith('audio/')) return 'audio'
  if (mimeType !== undefined && mimeType.startsWith('video/')) return 'video'
  if (mimeType !== undefined) return 'image'
  return 'text'
}

/**
 * Kinds whose bytes come from `GET /api/files/raw` and render from a blob URL.
 * Playability still depends on the codec inside the container; the allow-list
 * only fixes the served MIME type.
 */
export type RawMediaPreviewKind = 'image' | 'pdf' | 'audio' | 'video'

/** Whether the pane loads this kind as raw bytes instead of text. */
export function isRawMediaPreviewKind(
  kind: WorkspaceFilePreviewKind,
): kind is RawMediaPreviewKind {
  return kind === 'image' || kind === 'pdf' || kind === 'audio' || kind === 'video'
}
