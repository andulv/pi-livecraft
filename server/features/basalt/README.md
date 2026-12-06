# Basalt details

`BasaltDetailsService` serves `POST /api/basalt/details`, the on-demand reads behind the Basalt card's live line and its details dialog (requests, performance and cache, engine and hardware, log). The backend holds no Basalt credentials: Pi resolves the `basalt` provider's connection, so each read sends the Basalt extension's private `/livecraft-basalt-details <nonce> [log]` command to the requesting session and answers with the `pi-livecraft.basalt-details` status report that carries the same nonce. Reports are validated by `shared/basalt-details.ts`, carry request metadata only (never prompt or reply text), and are not broadcast to browser tabs.

Before sending, the service checks the session's cached command list, because a session without the Basalt extension would pass the command text to the model as a prompt; it then answers 409. Concurrent reads of the same kind share one command. The card polls once per quota report and every 5 s while Basalt reports work; the dialog polls every 3 s (5 s with the log) and pauses while the page is hidden.

Main coverage: `test/basalt-details.test.ts`.
