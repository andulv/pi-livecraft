/** Short text glyph for a file kind, shared by the explorer rows and viewer tabs. */
export function fileIcon(name: string): string {
  const extension = name.split('.').at(-1)?.toLowerCase()
  if (extension === 'md' || extension === 'mdx') return 'M'
  if (extension === 'json' || extension === 'yaml' || extension === 'yml') return '{}'
  if (extension === 'xml' || extension === 'html') return '<>'
  if (extension === 'ts' || extension === 'tsx' || extension === 'js' || extension === 'jsx')
    return '◇'
  return '·'
}
