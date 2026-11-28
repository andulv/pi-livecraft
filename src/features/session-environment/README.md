# Session environment widget

The environment widget answers the question the Pi terminal answers at startup: what does this session have loaded? Livecraft can show more than the terminal, so each entry carries its description, source, and location.

## What it shows

- **Context** — the selected session's model and thinking level, and context-window usage with the same pressure thresholds as the composer.
- **Runtime inventory** — a flat overview whose default view is **Extensions**. Every extension appears once, with an owner chip (**Pi**, **Livecraft**, **Project**, **External**, or **SDK**), compact command/tool counts, and a loaded/active state. A row expands only for its source path, provenance, commands, and tools; owner group headers are intentionally absent so the complete extension set is visible quickly. If the extension published settings, a gear action opens a focused dialog containing only that extension's controls, with an option to open the full Pi extensions tab.
- **Alternate views** — the same section's selector switches between Tools, Skills, and Prompt templates instead of repeating those resources below the extension list. Search applies to the selected view. Each tool has a compact active/off switch for the current session; hidden tools are locked, while codemode/deferred tools keep their indirect reachability semantics. Tool rows expose exposure mode, parameter schemas, and estimated prompt footprint; skill rows expose paths and descriptions. Counts label configured tools as available, not loaded into context, and footprint estimates use a four-characters-per-token heuristic.
- **Scope** — this is explicitly a per-session runtime view, not an on-disk installation scan. Explicit `--extension` paths let Livecraft show hook-only modules that register no command or tool; auto-discovered hook-only extensions remain unavailable through Pi's public runtime API.
- **Assembled system prompt** — collapsed by default so the inventory stays prominent. Expanding it shows the exact text Pi sends next turn; each owner marker carries the section's tokens, chars, and share of the total prompt. Sections cover Pi's default prompt, SDK tools, each extension file, project context files (whose content is embedded in the prompt), and unattributed session contributions. Ownership comes from the tool registry, and the extension locates each contribution verbatim in the assembled text to publish its char offsets, so the rendered slices concatenate back to the exact prompt.

Tools, resources, skill provenance, and context files arrive through the versioned `pi-livecraft.environment` status payload published by the [session-environment extension](/pi-extensions/README.md). The snapshot's `get_commands` data is retained as a fallback and enrichment source, so prompt and command information can still render before the first environment reading lands.

## Ownership and data flow

`App.tsx` owns the shared environment snapshot. `SessionEnvironmentWidget` renders it together with the selected session's snapshot (commands, stats, state).

Requests travel through `src/api.ts` and the [session-environment backend capability](/server/features/session-environment/README.md). The environment is cached per Pi session, so the widget always shows the selected session's own report and never another project's data. Tool changes run as one private slash-command RPC and the extension republishes the resulting inventory; the selected active-tool list is stored as a hidden custom session entry and restored on session start or branch navigation. The backend restores its cache from an idle session on manager reconnect, so readings normally arrive without a manual refresh. Resource aggregation happens inside Pi from public provenance metadata and explicit CLI arguments; no new file scan is added.

Focused coverage: `test/session-environment.test.ts`.
