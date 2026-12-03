import type { SessionEnvironmentTool } from '../../../shared/types.ts'

/** Registry fields shared by the inventory and the next-run declarations preview. */
export function ToolDefinitionFields(
  { tool }: { tool: Pick<SessionEnvironmentTool, 'definition' | 'description' | 'params'> },
) {
  const { definition, params } = tool
  const description = definition?.description ?? tool.description
  return (
    <>
      {description && (
        <div>
          <span className='environment-resource-detail-label'>Description</span>
          <p className='environment-tool-text'>{description}</p>
        </div>
      )}
      {definition
        ? (
          <div>
            <span className='environment-resource-detail-label'>Arguments · JSON Schema</span>
            <pre
              aria-label='Argument schema'
              className='environment-tool-params environment-tool-schema'
              role='region'
              tabIndex={0}
            >
              {JSON.stringify(definition.parameters, null, 2)}
            </pre>
          </div>
        )
        : params && params.length > 0 && (
          <div>
            <span className='environment-resource-detail-label'>Argument summary</span>
            <div className='environment-tool-params'>
              {params.map((param) => (
                <div key={param.name}>
                  <b>{param.name}</b>
                  {param.type && <span className='environment-param-type'>: {param.type}</span>}
                  {!param.required && (
                    <span className='environment-param-optional'>(optional)</span>
                  )}
                  {param.description && <span>— {param.description}</span>}
                </div>
              ))}
            </div>
          </div>
        )}
    </>
  )
}
