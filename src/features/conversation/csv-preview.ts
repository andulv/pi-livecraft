/** Bounds a surface accepts for one delimited preview. */
export interface CsvPreviewLimits {
  maxCellCharacters: number
  maxColumns: number
  maxRows: number
  maxScanCharacters: number
  maxSourceCharacters: number
}

/** The conversation card's bounds: the smallest safe set, shared by its tests. */
export const csvPreviewLimits: CsvPreviewLimits = {
  maxCellCharacters: 160,
  maxColumns: 8,
  maxRows: 20,
  maxScanCharacters: 64_000,
  maxSourceCharacters: 20_000,
}

export interface CsvPreview {
  rows: string[][]
  truncated: boolean
}

export interface CsvPreviewOptions {
  /** Bounds for this surface; the conversation defaults are the smallest safe set. */
  limits?: CsvPreviewLimits
  /** Cell separator; sniffed from the first line when omitted. */
  delimiter?: string
}

/** Separators a delimited preview can carry, in match order. */
const csvDelimiters = [',', '\t', ';'] as const

/**
 * Picks the separator from the first line by counting candidates. A tie keeps
 * the comma, which is the format the name promises.
 */
export function detectCsvDelimiter(content: string): string {
  const firstLine = content.slice(
    0,
    content.indexOf('\n') === -1
      ? content.length
      : content.indexOf('\n'),
  )
  let best = ','
  let bestCount = 0
  for (const delimiter of csvDelimiters) {
    const count = firstLine.split(delimiter).length - 1
    if (count > bestCount) {
      best = delimiter
      bestCount = count
    }
  }
  return best
}

/** Parses only the bounded prefix needed to render a safe CSV preview. */
export function parseCsvPreview(
  content: string,
  { limits = csvPreviewLimits, delimiter }: CsvPreviewOptions = {},
): CsvPreview {
  const { maxCellCharacters, maxColumns, maxRows, maxScanCharacters } = limits
  const separator = delimiter ?? detectCsvDelimiter(content)
  const rows: string[][] = []
  let index = 0
  let truncated = false

  while (index < content.length && index < maxScanCharacters && rows.length < maxRows) {
    const row: string[] = []
    let cell = ''
    let cellTruncated = false
    let column = 0
    let inQuotes = false
    let rowEnded = false

    const append = (character: string) => {
      if (cell.length < maxCellCharacters) cell += character
      else cellTruncated = true
    }
    const pushCell = () => {
      if (column < maxColumns) row.push(`${cell}${cellTruncated ? '…' : ''}`)
      else truncated = true
      column++
      if (cellTruncated) truncated = true
      cell = ''
      cellTruncated = false
    }

    while (index < content.length && index < maxScanCharacters) {
      const character = content[index]
      if (character === '"') {
        if (inQuotes && content[index + 1] === '"') {
          append('"')
          index += 2
          continue
        }
        inQuotes = !inQuotes
        index++
        continue
      }
      if (!inQuotes && character === separator) {
        pushCell()
        index++
        continue
      }
      if (!inQuotes && (character === '\n' || character === '\r')) {
        pushCell()
        rowEnded = true
        index++
        if (character === '\r' && content[index] === '\n') index++
        break
      }
      append(character)
      index++
    }

    if (!rowEnded && (cell.length > 0 || column > 0 || index >= content.length)) pushCell()
    if (row.length > 0) rows.push(row)
    if (index >= maxScanCharacters && index < content.length) truncated = true
  }

  if (index < content.length) truncated = true
  return { rows, truncated }
}

/** Returns a bounded source view while preserving the complete content for copying. */
export function csvSourcePreview(content: string): { text: string; truncated: boolean } {
  const maxCharacters = csvPreviewLimits.maxSourceCharacters
  return content.length <= maxCharacters
    ? { text: content, truncated: false }
    : { text: `${content.slice(0, maxCharacters)}…`, truncated: true }
}
