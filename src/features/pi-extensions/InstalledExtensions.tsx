import { useEffect, useState } from 'react'
import {
  maxCatalogWorkspaces,
  type ObservedExtensionDetails,
  type PiExtensionCatalogGroup,
  type PiInstalledExtension,
} from '../../../shared/pi-extension-catalog.ts'
import { getObservedExtensionDetails, getPiExtensionCatalog } from '../../api.ts'
import { formatTokens } from '../composer/composer-utils.ts'
import { resourceNameOf } from '../session-environment/resource-inventory.ts'
import { ToolDefinitionFields } from '../session-environment/ToolDefinitionFields.tsx'

const groupLabels: Record<PiExtensionCatalogGroup['kind'], string> = {
  builtin: 'Pi built-ins',
  livecraft: 'Bundled with Livecraft',
  user: 'Personal installation',
  project: 'Workspace installation',
}

export function InstalledExtensions(
  { workspaces, revision }: { workspaces: readonly string[]; revision: number },
) {
  const [groups, setGroups] = useState<PiExtensionCatalogGroup[]>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let active = true
    setLoading(true)
    setError(undefined)
    void getPiExtensionCatalog(
      workspaces.slice(0, maxCatalogWorkspaces),
      revision ? 'extension-catalog:refresh' : 'extension-catalog:open',
    )
      .then((next) => {
        if (active) setGroups(next)
      })
      .catch((cause) => {
        if (active) setError(cause instanceof Error ? cause.message : 'Could not read the catalog.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [workspaces, revision])

  return (
    <div aria-busy={loading} className='pi-extension-catalog'>
      <p>
        Installed extensions, not a session loadout. No extension code is run to build this list.
      </p>
      {workspaces.length > maxCatalogWorkspaces && (
        <p>Showing the first {maxCatalogWorkspaces} registered workspaces.</p>
      )}
      {loading && <p role='status'>Reading installed extensions…</p>}
      {error && <p className='pi-extension-settings-error' role='alert'>{error}</p>}
      {groups?.filter((group) => group.extensions.length || group.error).map((group) => (
        <section
          aria-label={groupLabels[group.kind]}
          className='pi-extension-catalog-group'
          key={`${group.kind}:${group.path ?? ''}`}
        >
          <h2>{groupLabels[group.kind]}</h2>
          {group.path && <small className='extension-settings-path'>{group.path}</small>}
          {group.error && <p className='pi-extension-settings-error' role='alert'>{group.error}</p>}
          {group.extensions.map((extension) => (
            <InstalledExtension extension={extension} key={`${extension.path}:${revision}`} />
          ))}
        </section>
      ))}
    </div>
  )
}

function InstalledExtension({ extension }: { extension: PiInstalledExtension }) {
  const [details, setDetails] = useState<ObservedExtensionDetails | null>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const name = resourceNameOf(extension.path)
  function readDetails(): void {
    if (details !== undefined || loading) return
    setLoading(true)
    setError(undefined)
    void getObservedExtensionDetails(extension.path)
      .then(setDetails)
      .catch(() => setError('Could not read observed details. Collapse and reopen to retry.'))
      .finally(() => setLoading(false))
  }
  const chars = details?.tools.reduce((total, tool) => total + (tool.estimatedContextChars ?? 0), 0)
    ?? 0
  return (
    <details
      className='extension-settings-group'
      onToggle={(event) => {
        if (
          event
            .currentTarget
            .open
        ) readDetails()
      }}
    >
      <summary>
        <strong title={extension.path}>{name}</strong>
        <small>{extension.enabled ? 'Enabled' : 'Disabled'}</small>
      </summary>
      <div className='extension-settings-group-content'>
        <p>{extension.source}</p>
        <small className='extension-settings-path'>{extension.path}</small>
        {extension.origin === 'package' && extension.baseDir && extension.baseDir !== extension.path
          && <small className='extension-settings-path'>Package: {extension.baseDir}</small>}
        {loading && <p role='status'>Reading observed details…</p>}
        {error && <p className='pi-extension-settings-error' role='alert'>{error}</p>}
        {details === null && (
          <p>
            Commands, tools, and prompt guidance have not been observed yet.
          </p>
        )}
        {details && (
          <>
            <p>
              Last observed {new Date(details.observedAt)
                .toLocaleString()}. This is not a live loadout.
            </p>
            {chars > 0 && (
              <p>Observed tool definitions: ~{formatTokens(Math.ceil(chars / 4))} tokens</p>
            )}
            {details.commands.length > 0 && (
              <div>
                <span className='environment-resource-detail-label'>Commands</span>
                <ul className='pi-extension-commands'>
                  {details.commands.map((command) => (
                    <li key={command}>{command.startsWith('/') ? command : `/${command}`}</li>
                  ))}
                </ul>
              </div>
            )}
            {details.tools.length > 0 && (
              <span className='environment-resource-detail-label'>Registered tools</span>
            )}
            {details.tools.map((tool) => (
              <details
                className='extension-settings-advanced pi-extension-catalog-tool'
                key={tool.name}
              >
                <summary>
                  {tool.name}
                  {tool.exposure && ` · ${tool.exposure}`}
                  {tool.estimatedContextChars !== undefined
                    && ` · ~${formatTokens(Math.ceil(tool.estimatedContextChars / 4))} tok`}
                </summary>
                <div className='extension-settings-group-content'>
                  <ToolDefinitionFields tool={tool} />
                  {tool.definition?.promptSnippet && (
                    <div>
                      <span className='environment-resource-detail-label'>Prompt snippet</span>
                      <p className='environment-tool-text'>{tool.definition.promptSnippet}</p>
                    </div>
                  )}
                  {!!tool.definition?.promptGuidelines?.length && (
                    <div>
                      <span className='environment-resource-detail-label'>Prompt guidelines</span>
                      <ul className='environment-tool-text environment-tool-guidelines'>
                        {tool.definition.promptGuidelines.map((rule, index) => (
                          <li key={index}>{rule}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </details>
            ))}
            {details.commands.length === 0 && details.tools.length === 0 && (
              <p>No commands or tools reported.</p>
            )}
          </>
        )}
      </div>
    </details>
  )
}
