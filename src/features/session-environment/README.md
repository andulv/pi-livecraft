# Session environment widget

The environment widget answers the question the Pi terminal answers at startup: what does this session have loaded? Livecraft can show more than the terminal, so each entry carries its description, source, and location.

## What it shows

- **Context** — the selected session's model and thinking level, and context-window usage with the same pressure thresholds as the composer.
- **Loaded resources** — a unified runtime inventory grouped by ownership: **Pi**, **Livecraft**, **Project**, **External**, and **SDK**. Rows distinguish tool sets, extensions, skills, and prompt templates; extensions expose registered commands and each tool's active/off state. The view accepts an owner filter and text search across names, paths, commands, and tools. It is explicitly a per-session runtime view, not an on-disk installation scan. Explicit `--extension` paths let Livecraft show hook-only modules that register no command or tool; auto-discovered hook-only extensions remain unavailable through Pi's public runtime API.
- **Tools** — every configured tool grouped by runtime owner and extension source, with its description and active state; the section and source groups expand independently, extension groups show their source path, rows with parameter schemas expand on click, and a filter box narrows the list by name or description. Counts label configured tools as available, not loaded into context. The widget also shows a clearly labelled estimate of each active tool's prompt footprint from its name, description, and parameter schema; it uses a four-characters-per-token heuristic rather than a model-specific token count.
- **Skills** — available skills grouped by runtime owner and Pi provenance, with each `SKILL.md` path and description. The footprint is the measured entry — the name and description Pi places in the system prompt for each available skill; skill file contents load only on invocation and never cross the boundary. Token counts use the same four-characters-per-token heuristic as tools.
- **Assembled system prompt** — collapsed by default so the inventory stays prominent. Expanding it shows the exact text Pi sends next turn; each owner marker carries the section's tokens, chars, and share of the total prompt. Sections cover Pi's default prompt, SDK tools, each extension file, project context files (whose content is embedded in the prompt), and unattributed session contributions. Ownership comes from the tool registry, and the extension locates each contribution verbatim in the assembled text to publish its char offsets, so the rendered slices concatenate back to the exact prompt.

Tools, resources, skill provenance, and context files arrive through the versioned `pi-livecraft.environment` status payload published by the [session-environment extension](/pi-extensions/README.md). The snapshot's `get_commands` data is retained as a fallback and enrichment source, so prompt and command information can still render before the first environment reading lands.

## Ownership and data flow

`App.tsx` owns the shared environment snapshot. `SessionEnvironmentWidget` renders it together with the selected session's snapshot (commands, stats, state).

Requests travel through `src/api.ts` and the [session-environment backend capability](/server/features/session-environment/README.md). The environment is cached per Pi session, so the widget always shows the selected session's own report and never another project's data. The backend restores its cache from an idle session on manager reconnect, so readings normally arrive without a manual refresh. Resource aggregation happens inside Pi from public provenance metadata and explicit CLI arguments; no new file scan or Pi RPC is added.

Focused coverage: `test/session-environment.test.ts`.
