# Pi extensions widget

The Global group on the right rail exposes settings published by Pi extensions. These are Pi-wide values shared with the `pi` command line, not settings of the selected session. Each extension expands into its own controls, with advanced settings folded separately. Defaults, environment overrides, and reload requirements are shown when reported. The panel does not load or unload extensions.

`PiExtensionsWidget` owns this view and reads settings through `src/api.ts` only when the panel opens or the user refreshes. Each edit uses the existing [extension settings capability](/server/features/extension-settings/README.md), and the returned snapshot updates the controls. Selects commit immediately; text commits on blur or Enter. Reset clears the stored override and restores the extension default.

The Session environment inventory continues to show loaded extensions and per-session tool controls. It does not read or edit the global extension settings document.
