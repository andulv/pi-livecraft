# Pi extensions widget

The Global group on the right rail lists extensions independently of the selected session. **Inventory** groups Pi built-ins, extensions bundled with Livecraft, personal installations, and each registered workspace's installations. The status is configured for that scope, subject to workspace trust and overrides; it is not a runtime activation toggle. The resolver includes disabled installed entries and skips missing packages without installing them.

Expand an entry for its source and installation path. If Pi previously reported that exact extension path, the row shows the most recent registration metadata: command names, tool definitions and argument schemas, available snippets and guidelines, and estimated tool-definition sizes. Unknown details are labeled as not observed, not as empty. This view never runs an extension, copies a session prompt, or shows a session's active tools as global state.

**Settings** edits extension-published values shared with the `pi` command line. Defaults, environment overrides, advanced fields, and reload requirements are unchanged. The widget reads settings when that view opens and after a manual refresh; writes return the updated snapshot. Selects commit immediately; text commits on blur or Enter. Reset restores the extension default.

The [catalog backend](/server/features/pi-extension-catalog/README.md) handles discovery and observed reads. Runtime inventory stays in Session environment.
