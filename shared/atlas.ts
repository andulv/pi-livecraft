/**
 * HTTP contract between Livecraft's Atlas tab and the backend reads of a workspace's `.atlas/` folder,
 * which the Atlas Pi extension (`pi-extensions/atlas/`) builds.
 */

/** Generated files the tab may read; `model.json` and `index.json` stay private to the build. */
export const atlasFileNames = ['atlas.html', 'diffs.json', 'source.json'] as const
export type AtlasFileName = (typeof atlasFileNames)[number]

export function isAtlasFileName(value: unknown): value is AtlasFileName {
  return typeof value === 'string' && (atlasFileNames as readonly string[]).includes(value)
}

/** `GET /api/atlas/status`: whether the workspace has a model and a built page. */
export interface AtlasStatus {
  /** `.atlas/model.json` exists: the workspace has been mapped at least once. */
  model: boolean
  /** The built page; its modification time tells the tab when a rebuild happened. */
  page: { mtimeMs: number; size: number } | null
}
