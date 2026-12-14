# Providers and logins widget

`ProvidersWidget.tsx` is a global right-sidebar panel: one card per provider for which Pi resolves a credential, plus cards for stored credentials that no longer resolve so they can be repaired. Each card shows the display name and id, the credential kind (subscription login, stored API key, environment variable, `models.json`, runtime, or ambient), Pi's credential label, and the model count. No credential value ever reaches the browser.

- **Log in / Log in again** asks the backend to start `pi auth login <provider>` in a new embedded terminal and opens its tab through `useViewerTerminals().openTerminal`, passed from `App.tsx` via `RightSidebar`.
- **Log out** appears only for stored credentials, asks for confirmation, and runs `pi auth logout`.
- **Log in to another provider** lists the providers Pi knows without a credential.

The report is read on open (and refreshed once when the backend has none yet) and by the refresh button; it does not poll. Backend contract: [providers capability](/server/features/providers/README.md).
