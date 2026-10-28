import type { CsvPreview } from './csv-preview.ts'

/**
 * Renders a bounded CSV preview as a table. Callers own the parse bounds, so the
 * conversation's small card and the file pane's wide table share one component;
 * each surface restyles `.csv-table` from its own feature stylesheet.
 */
export function CsvTable({ preview }: {
  preview: CsvPreview
}) {
  const [header, ...body] = preview.rows
  if (!header) return <pre className='csv-table-empty'>No CSV rows.</pre>

  return (
    <div className='csv-table'>
      <table aria-label='CSV preview'>
        <thead>
          <tr>
            {header.map((cell, index) => <th key={index} scope='col' title={cell}>{cell}</th>)}
          </tr>
        </thead>
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, columnIndex) => <td key={columnIndex} title={cell}>{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      {preview.truncated && (
        <p className='csv-table-notice'>
          Preview limited for performance.
        </p>
      )}
    </div>
  )
}
