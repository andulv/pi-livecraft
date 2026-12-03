export interface SessionFolderSummary {
  path: string
  count: number
}

export interface SessionFolderTreeNode {
  key: string
  label: string
  count: number
  path?: string
  children: SessionFolderTreeNode[]
}

interface MutableFolderNode {
  key: string
  label: string
  count: number
  directCount: number
  path?: string
  children: Map<string, MutableFolderNode>
}

function splitFolderPath(path: string): { root: string; parts: string[] } {
  const normalized = path.replaceAll('\\', '/')
  const drive = normalized.match(/^([A-Za-z]:)(?:\/|$)/)
  if (drive) {
    return {
      root: `${drive[1]}/`,
      parts: normalized.slice(drive[0].length).split('/').filter(Boolean),
    }
  }
  const unc = normalized.match(/^\/\/([^/]+)\/([^/]+)(?:\/|$)/)
  if (unc) {
    return {
      root: `//${unc[1]}/${unc[2]}`,
      parts: normalized.slice(unc[0].length).split('/').filter(Boolean),
    }
  }
  return {
    root: normalized.startsWith('/') ? '/' : '',
    parts: normalized.replace(/^\/+/, '').split('/').filter(Boolean),
  }
}

function childKey(path: string, label: string): string {
  if (!path || path.endsWith('/') || path.endsWith('\\')) return `${path}${label}`
  return `${path}/${label}`
}

function addFolder(root: Map<string, MutableFolderNode>, folder: SessionFolderSummary): void {
  const { root: rootLabel, parts } = splitFolderPath(folder.path)
  if (!parts.length && !rootLabel) return
  const rootKey = rootLabel || parts.shift()!
  let node = root.get(rootKey)
  if (!node) {
    node = {
      key: rootKey,
      label: rootKey,
      count: 0,
      directCount: 0,
      children: new Map(),
    }
    root.set(rootKey, node)
  }
  node.count += folder.count
  for (const part of parts) {
    const key = childKey(node.key, part)
    let child = node.children.get(part)
    if (!child) {
      child = {
        key,
        label: part,
        count: 0,
        directCount: 0,
        children: new Map(),
      }
      node.children.set(part, child)
    }
    child.count += folder.count
    node = child
  }
  node.directCount = folder.count
  node.path = folder.path
}

function materialize(node: MutableFolderNode): SessionFolderTreeNode {
  let current = node
  let label = node.label
  while (
    current.directCount === 0 && current.children.size === 1
    && !current.path
  ) {
    const child = current.children.values().next().value
    if (!child) break
    label = label.endsWith('/') ? `${label}${child.label}` : `${label}/${child.label}`
    current = child
  }
  return {
    key: current.key,
    label,
    count: current.count,
    ...(current.path ? { path: current.path } : {}),
    children: [...current.children.values()]
      .map(materialize)
      .sort((left, right) => left.label.localeCompare(right.label)),
  }
}

/** Builds a compact, path-aware hierarchy for the session library's folder navigator. */
export function buildSessionFolderTree(
  folders: readonly SessionFolderSummary[],
): SessionFolderTreeNode[] {
  const roots = new Map<string, MutableFolderNode>()
  for (const folder of folders) addFolder(roots, folder)
  return [...roots.values()]
    .map(materialize)
    .sort((left, right) => left.label.localeCompare(right.label))
}

/** Keeps matching branches and descendants visible while a user filters the tree. */
export function filterSessionFolderTree(
  nodes: readonly SessionFolderTreeNode[],
  query: string,
): SessionFolderTreeNode[] {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return [...nodes]
  return nodes.flatMap(node => {
    const children = filterSessionFolderTree(node.children, needle)
    const ownMatch = node.label.toLocaleLowerCase().includes(needle)
      || node.path?.toLocaleLowerCase().includes(needle) === true
    if (!ownMatch && children.length === 0) return []
    return [{ ...node, children: ownMatch ? node.children : children }]
  })
}
