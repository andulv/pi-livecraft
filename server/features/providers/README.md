# Providers backend capability

`ProviderService` keeps the newest `pi-livecraft.providers` report (validated by `shared/providers.ts`) from any Pi session. Credentials belong to the Pi installation, not to a session, so one report describes them all; an older report never replaces a newer one. The `providers.ts` extension publishes at every session start, and a refresh sends `/livecraft-providers` to the requesting session when it runs, otherwise to an idle one. After the manager connects, the backend asks for one refresh because its cache starts empty.

Login and logout use Pi's public credential CLI rather than Pi internals:

- `POST /api/providers/logout` runs `pi auth logout <provider>` (resolved through `resolvePiLauncher`, without a shell), then refreshes; the extension re-reads Pi's credential store before reporting, since running Pi processes otherwise keep their in-memory login status. It removes only the stored credential; environment variables and `models.json` stay unchanged.
- `POST /api/providers/login` creates a workspace terminal named `Login <provider>`, starts its shell, and types `pi auth login <provider>`, which requires an interactive terminal. The route returns the terminal so the frontend opens its tab; the user finishes the OAuth or API-key flow there and refreshes the widget.

Provider ids reach that command line, so routes and the service accept only `isProviderId` identifiers. HTTP paths remain in `server/backend.ts`. Main coverage: `test/providers.test.ts`.
