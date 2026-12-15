# Providers and logins widget

`ProvidersWidget.tsx` is a global right-sidebar panel: one card per provider for which Pi resolves a credential, plus cards for stored credentials that no longer resolve so they can be repaired. Cards are kept compact so many fit on screen. Each heading shows the display name, the id and model count on one muted line, the credential kind as a heading chip, with the account's plan stacked under it when the provider reports one (subscription login, stored API key, environment variable, `models.json`, runtime, or ambient; Pi's credential label, such as an environment variable name, is its hover text), and icon buttons for the login actions. No credential value ever reaches the browser.

- **Log in** (arrow into a door) asks the backend to start `pi auth login <provider>` in a new embedded terminal and opens its tab through `useViewerTerminals().openTerminal`, passed from `App.tsx` via `RightSidebar`.
- **Log out** (arrow out of a door) appears only for stored credentials, asks for confirmation, and runs `pi auth logout`.
- **Log in to another provider** lists the providers Pi knows without a credential.

## Arranging cards

A card with provider content collapses and expands from its title (a chevron beside the name; the button covers the name and subtitle). Cards reorder by dragging the grip at the left of the heading, which shows a drop line above or below the card under the pointer, or from the keyboard with Alt+Up and Alt+Down on the focused grip. `provider-card-layout.ts` keeps the order and the collapsed ids in `pi-livecraft.provider-cards`, listed in the preference registry; saved ids come first, a newly configured provider joins after them in the default order, and a provider that is temporarily gone keeps its saved place. Covered by `test/provider-card-layout.test.ts`.

## Provider-specific components

A card renders the provider's own component when `components/<provider-id>.tsx` exists, where the file name is the Pi provider id (`openai-codex.tsx`, `zai.tsx`). `provider-components.ts` discovers these files with Vite's `import.meta.glob`; there is no registry to edit. The module's default export receives `ProviderComponentProps` (the provider, the shared quota snapshot, the current minute, and the quota refresh, reset, and Basalt detail actions) and renders between the card's facts and its login actions. An optional `Icon` export replaces the card's monogram. Helpers specific to one provider live in a subfolder of the same name (`components/basalt/`), which the glob does not pick up. Quota components and their shared parts are described in [provider quotas](quota/README.md).

To add one, create `components/<provider-id>.tsx` with a default-exported component, and add an `Icon` export when the provider has a mark. A provider with several ids (the Qwen Token Plan variants) gets one small file per id that renders the shared component.

## Refresh

The provider report is read on open (and refreshed once when the backend has none yet) and by the refresh button, which also refreshes quota readings when a Pi session is open; neither polls. Backend contract: [providers capability](/server/features/providers/README.md).
