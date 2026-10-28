/**
 * One file-format classifier for every surface: the file pane, the conversation's
 * tool-call cards and Markdown fences, and the backend raw-file route. The
 * backend is authoritative for what `GET /api/files/raw` serves — only the MIME
 * types below, classified from the resolved path's final extension, never from a
 * client-provided MIME type. SVG and HTML stay on the text endpoint so they are
 * never returned as a same-origin executable document; `.reladraw` files stay on
 * the text endpoint too, with their rendered SVG served as text by
 * `/api/files/diagram`.
 */

/** Language ids registered by the conversation `CodeHighlighter`. */
export type CodeLanguage =
  | 'bash'
  | 'csharp'
  | 'css'
  | 'javascript'
  | 'json'
  | 'markdown'
  | 'markup'
  | 'typescript'

/**
 * Single lowercase table keyed by path extension, which doubles as the Markdown
 * fence name for the same format. An id outside `CodeLanguage` never reaches the
 * highlighter, so this table is also the allow-list of highlightable languages.
 */
const codeLanguages: Readonly<Record<string, CodeLanguage>> = Object.freeze({
  bash: 'bash',
  cjs: 'javascript',
  cs: 'csharp',
  csharp: 'csharp',
  css: 'css',
  fish: 'bash',
  htm: 'markup',
  html: 'markup',
  js: 'javascript',
  json: 'json',
  jsx: 'javascript',
  markdown: 'markdown',
  md: 'markdown',
  mjs: 'javascript',
  sh: 'bash',
  shell: 'bash',
  svg: 'markup',
  ts: 'typescript',
  tsx: 'typescript',
  typescript: 'typescript',
  xml: 'markup',
  zsh: 'bash',
})

/**
 * Lowercase extension to MIME type for media served by `GET /api/files/raw`.
 * Text formats never belong here: the route would return them as same-origin
 * documents, and the pane renders them from the text endpoint instead.
 */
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

/** How a workspace file is presented: rendered, structured, or as source text. */
export type WorkspaceFilePreviewKind =
  | 'markdown'
  | 'html'
  | 'svg'
  | 'diagram'
  | 'csv'
  | 'code'
  | 'image'
  | 'pdf'
  | 'audio'
  | 'video'
  | 'text'

/** Kinds whose bytes come from `GET /api/files/raw` and render from a blob URL. */
export type RawMediaPreviewKind = 'image' | 'pdf' | 'audio' | 'video'

/** Lowercase final extension of a path, or `''` when it has none. */
function fileExtension(path: string): string {
  return path.split(/[\\/]/).at(-1)?.split('.').at(-1)?.toLowerCase() ?? ''
}

/**
 * Classifies a path by its lowercase final extension. Markup, diagram, and
 * Markdown extensions win over the language table because those kinds render,
 * and only `code` carries a highlight language.
 */
export function classifyWorkspaceFilePreview(path: string): WorkspaceFilePreviewKind {
  const extension = fileExtension(path)
  if (extension === 'md' || extension === 'markdown') return 'markdown'
  if (extension === 'html' || extension === 'htm') return 'html'
  if (extension === 'svg') return 'svg'
  if (extension === 'reladraw') return 'diagram'
  if (extension === 'csv') return 'csv'
  const mimeType = rawPreviewMimeTypes[extension]
  if (mimeType === 'application/pdf') return 'pdf'
  if (mimeType !== undefined && mimeType.startsWith('audio/')) return 'audio'
  if (mimeType !== undefined && mimeType.startsWith('video/')) return 'video'
  if (mimeType !== undefined) return 'image'
  if (codeLanguages[extension] !== undefined) return 'code'
  return 'text'
}

/** Highlight language for a lowercase extension or Markdown fence name. */
export function codeLanguageForName(name: string): CodeLanguage | null {
  return codeLanguages[name.toLowerCase()] ?? null
}

/** Highlight language for a path's own source text, including markup kinds. */
export function codeLanguageFor(path: string): CodeLanguage | null {
  return codeLanguageForName(fileExtension(path))
}

/** Whether a surface loads this kind as raw bytes instead of text. */
export function isRawMediaPreviewKind(
  kind: WorkspaceFilePreviewKind,
): kind is RawMediaPreviewKind {
  return kind === 'image' || kind === 'pdf' || kind === 'audio' || kind === 'video'
}

/**
 * Whether this kind has anything to show besides its source text. Playability of
 * media still depends on the codec inside the container; the allow-list only
 * fixes the served MIME type.
 */
export function hasRenderedPreview(kind: WorkspaceFilePreviewKind): boolean {
  return kind === 'markdown' || kind === 'html' || kind === 'svg' || kind === 'diagram'
}
