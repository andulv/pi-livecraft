# Pi extension catalog

`POST /api/pi-extension-catalog` takes up to 64 absolute workspace paths from the browser's loaded project registry. `extension-catalog.ts` shares concurrent identical requests and runs one bounded offline Node worker, not a Pi session. The worker imports the configured Pi installation's public SDK, resolves installation paths with `DefaultPackageManager.resolve` and a skip-missing callback, and never loads extension factories, prompts a model, or changes settings. Workspace lists inspect the configuration, not whether Pi has granted project trust. Only source kinds and local paths cross the boundary, not potentially credential-bearing package URLs. Livecraft's bundled entries reuse the same ordered path list as the manager's persistent launches.

`GET /api/pi-extension-catalog/details?path=...` returns the last observed registration at an exact path from the existing environment cache. It is read only on row expansion. It makes no Pi RPC, does not read any files, and omits the session identifier, active state, assembled prompt, and history. The result is optional, can be stale, and is not persisted across backend restarts.

Focused checks: `test/pi-extension-catalog.test.ts` and `test/session-environment.test.ts`.
