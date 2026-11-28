# Pi extensions

These extensions are loaded into every persistent Pi session started by Pi Livecraft. Disposable isolated prompts disable extensions unless their caller explicitly supplies paths:

- `ask-user-question.ts` registers the structured questionnaire tool and bridges its versioned payload through Pi's extension UI protocol.
- `quotas.ts` registers the private `/livecraft-quotas` command, publishes normalized OpenAI, Anthropic, Copilot, Z.AI, and Qwen Token Plan usage through a versioned status payload, and publishes the shared period-autostart setting.
- `copilot-rate-limits.ts` adds a short retry time and session/weekly limit hint to a matching Copilot 429 when available. On the first Copilot 429 after each session activation, it saves only allowlisted rate-limit and request-ID headers in a hidden `pi-livecraft.copilot-429` entry, readable through Pi RPC `get_entries` and excluded from model context. It makes no requests and does not change retry or monthly quota behavior. Focused coverage: `test/copilot-rate-limits.test.ts`.
- `response-controls.ts` registers the private `/livecraft-response-controls` command, persists per-session Responses-API verbosity and reasoning-summary overrides as session entries, and injects them into provider requests for supported GPT-5.x models.
- `shub-agents/` registers one `subagent_<name>` tool per bundled TypeScript agent definition. Each call runs a bounded, isolated, persisted child Pi session; the agent owns its prompt, arguments, tools, model list, and effort levels, while the extension shares process control, budget enforcement, progress, and ownership markers. See [`shub-agents/README.md`](shub-agents/README.md).
- `browser-session.ts` refreshes the unique `PLAYWRIGHT_CLI_SESSION` default on every logical session start (including pooled-process reuse), removes stale CDP hints, defaults `PLAYWRIGHT_MCP_CONFIG` to `playwright-cli.config.json` (automation markers hidden so Google sign-in works), and ensures the workspace `.playwright` marker exists. Shub children load it too.
- `session-environment.ts` registers the private `/livecraft-environment` and `/livecraft-set-tool` commands. It publishes loaded tools, their exposure mode, a runtime resource inventory with Pi/Livecraft/project/external/SDK ownership, context files, skills, and the assembled system prompt with owner-marked sections (char offsets into the text) through a versioned status payload. Tool toggles use Pi's public `setActiveTools` API and persist the active list as a hidden branch-specific session entry, restored on session start and tree navigation. The extension does not scan Pi's internals.

`server/pi-process.ts` owns the extension paths. These modules use Pi's public extension API and shared protocols only; they do not define Pi Livecraft HTTP routes. Extensions that publish settings should include their canonical source path with the setting group so the Session environment inventory can link the runtime row directly; name/path fallback keeps older publishers usable.

For requests displayed in the browser, keep the versioned payload parser in `shared/` and the UI-specific recognition and response flow in [`src/features/dialogs/`](/src/features/dialogs/README.md).

## Add an extension

Implement the smallest capability with Pi's public extension API, then add its path to the persistent-session arguments in `server/pi-process.ts`. Persistent sessions receive the extensions listed there; isolated prompts remain extension-free unless their caller explicitly supplies paths. Keep the extension independent of browser APIs and HTTP routing.

Use [Talk to Pi](/docs/HOW-TO-TALK-TO-PI.md) for public RPC commands and session data. Use [Run an isolated prompt](/docs/HOW-TO-RUN-ISOLATED-PROMPT.md) when the work must not affect the current session. If an extension emits browser UI, follow the [dialog contract](/src/features/dialogs/README.md) and validate a versioned payload in `shared/` rather than interpreting extension-specific data ad hoc in React.
