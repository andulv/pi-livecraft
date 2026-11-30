# Pi compaction

How Pi compacts a session, what can be configured or extended, and what Livecraft records and shows. Pi owns the behaviour; Livecraft only observes it. Facts below were verified against Pi 1.6.1 (`$(npm root -g)/@earendil-works/pi-coding-agent`: `docs/compaction.md`, `docs/settings.md`, `dist/core/compaction/`, `dist/core/agent-session.js`). Re-check them after a Pi upgrade.

Livecraft surfaces: the [compaction card](/src/features/conversation/README.md) and the [`compaction-telemetry` extension](/pi-extensions/README.md). Observations and open options from real sessions live in [the compaction investigation](/plans/investigations/compaction-behaviour.md).

## Pipeline

Only step 4 calls a model; everything else is deterministic.

1. **Trigger.** `threshold`: projected context exceeds the context window minus `reserveTokens`, checked after tool results and before a new prompt. `overflow`: the provider rejected the request as too long, or the reply stopped because the window filled; Pi omits that attempt (`context_edit`), compacts, then retries. `manual`: `/compact [focus]`, which first aborts any running turn, automatic compaction, or retry.
2. **Cut.** Walking back from the newest message, Pi keeps about `keepRecentTokens` verbatim, images included (each estimated at 4,800 characters, about 1,200 tokens). It cuts at a user, assistant, bash, or custom message, never between a tool call and its result. If one user turn alone exceeds the budget, the cut lands inside it (a *split turn*).
3. **Prepare.** Messages from the previous compaction's kept boundary (or the session start) up to the cut are summarized; with a split turn, the turn's earlier part is a separate *prefix*. The previous summary and cumulative read/modified file lists are carried along. `convertToLlm` then `serializeConversation` turn messages into `[User]:`, `[Assistant]:`, `[Assistant tool calls]: name(args)`, and `[Tool result]:` lines:
   - tool results keep their first 2,000 characters, followed by `[... N more characters truncated]`;
   - thinking blocks are dropped; images are dropped without a placeholder (`contentText` keeps only text parts), so an image-only message leaves no line;
   - tool-call arguments are kept in full;
   - the agent's system prompt and tool definitions are not sent.
4. **Summarize.** One request to the session's model at the session's current reasoning level, without tools and without prompt caching: Pi's summarizer system prompt, then `<conversation>…</conversation>`, `<previous-summary>…</previous-summary>` when present, the instructions, and `Additional focus: …` for manual focus text. A split turn adds a second request for the prefix. Output is capped by the model's `maxTokens` (reduced so input and output fit the window); hitting the cap fails the compaction rather than saving a partial summary.
5. **Save.** Pi joins a split-turn prefix summary under `**Turn Context (split turn):**`, appends `<read-files>` and `<modified-files>`, and appends a `compaction` entry (`summary`, `firstKeptEntryId`, `tokensBefore`, `usage`, `details` file lists, `systemMessage`).
6. **Continue.** The model now sees the agent system prompt, the summary, and the kept messages. Older entries stay in the session file (Livecraft still displays them) but are no longer sent.

### First and later compactions

| | First | Later |
|---|---|---|
| Instructions | Write a structured summary | Update the existing summary with the new messages |
| Previous summary | None | Sent in `<previous-summary>` |
| Summarized span | Session start → cut | Previous kept boundary → new cut; messages kept verbatim last time are summarized now |
| File lists | From these messages | Merged with the previous Pi-generated lists |

Summaries are chained: each is rewritten from the previous summary plus new messages, so anything a summary omits is gone for later turns, and the whole summary is re-emitted inside the output cap every time.

### Fixed instruction sizes (Pi 1.6.1)

| Text | Chars |
|---|---|
| Summarizer system prompt | 310 |
| First-summary instructions | 879 |
| Update instructions | 1,257 |
| Split-turn prefix instructions | 664 |

None of these are exported by Pi, so the session does not record them. The compaction dialog's "Pi instructions" tab reads them on request from the installed Pi package (`server/pi-compaction-prompts.ts`): it locates the `pi` command Livecraft launches, scans the bundle it runs for the constants, resolves only constant-to-constant interpolations, and reports a reason per prompt when something moved. This is a deliberate, display-only exception to using Pi's public interfaces; nothing depends on it.

## Configuration

Pi settings (`~/.pi/agent/settings.json`, project `.pi/settings.json`, editable in Livecraft's Pi settings):

| Setting | Default | Effect |
|---|---|---|
| `compaction.enabled` | `true` | Automatic compaction, threshold and overflow recovery alike; manual `/compact` still works. Global, not per model |
| `compaction.reserveTokens` | 16384 | Threshold = context window − reserve |
| `compaction.keepRecentTokens` | 20000 | Recent context kept verbatim |
| `compaction.modelOverrides["provider/model"]` | — | Per-model `reserveTokens` / `keepRecentTokens` only |
| `notices.compactionCosts` | `false` | Pi's own cost notice; no effect on compaction |

Also influential, but not compaction settings:

- **Model `maxTokens`** (models configuration) caps each summary request, including reasoning tokens.
- **Session reasoning level** is used as-is for the summary request.
- **`/compact` focus text** is appended as `Additional focus: …`.

Not configurable: the instructions, the summary format, the 2,000-character tool-result limit, dropping thinking and images, the summarizer model (always the session model), and its reasoning level.

## Extension points

All public in Pi 1.6.1:

| Hook or API | Use |
|---|---|
| `session_before_compact` | Receives the preparation (messages, split-turn prefix, previous summary, file operations, `tokensBefore`, effective settings), branch entries, focus text, reason, and `willRetry`. May cancel or return a complete `compaction` result, replacing Pi's summarizer (any model, prompt, or format). |
| `session_compact` / `session_compact_failed` | Outcome after the entry is appended, or failure/cancel with its error. |
| `serializeConversation`, `convertToLlm`, `generateSummary*`, `compact`, `prepareCompaction` | Exported building blocks for a custom summarizer. |
| `pi.appendEntry` | Hidden session data, never sent to the model (used by Livecraft telemetry). |
| Virtual models | A router sees compaction summaries as `reason: "direct"` and may choose their physical model and reasoning level. |

Research on manual context editing, custom compaction modes, and related community extensions: [Pi context editing and custom compaction](/plans/investigations/pi-context-editing-and-custom-compaction.md).

Not reachable: `before_provider_request` does not fire for summary requests, so the exact request payload cannot be observed; the instruction texts are module-private.

## What Livecraft records and shows

`pi-extensions/compaction-telemetry.ts` appends one hidden `livecraft.compaction-run` entry (about 1 KB) per attempt, including failed and cancelled ones: outcome and error, trigger, duration, model and limits, reasoning level, settings used, focus, and the input profile measured with Pi's public serializer (messages by role, entry range, split turn, previous summary size, characters sent, tool results truncated, thinking and images dropped, SHA-256 of the sent text). With the opt-in `captureInput` setting it also writes the sent text to `<session>.compaction-inputs/<run uuid>.json`. Contract: `shared/compaction-run.ts`.

The compaction card shows the header (trigger, context size, summary tokens in/out, duration), a four-line "What happened" pipeline, the settings used, context change and cost, the carried-forward system prompt, the summary, and a collapsed "How compaction works" note. Compactions from before the extension, or from sessions it did not observe, show only what Pi persisted.

Token totals per source in that dialog are measured from response usage, not tokenized: providers report one input and one output count per response, never a split by source, so each measured span is divided by characters. See [context token measurement](/plans/investigations/context-token-measurement.md) for the evidence.

The composer's context meter opens a manual compaction dialog with the facts that shape the next run and Pi's per-run levers: focus text, a reasoning level applied around the request (`set_thinking_level`, restored afterwards; adds two `thinking_level_change` entries), and the session's automatic-compaction switch (`set_auto_compaction`). Reserve and keep-recent stay Pi settings, read when a session starts.

### Diagnosing a compaction

- **Card first**: outcome, error, split turn, previous-summary size, and output tokens explain most failures.
- **Session file**: `compaction` and `livecraft.compaction-run` entries, `context_edit` omissions around overflows, and assistant `stopReason: "length"` replies.
- **App log** (`pi-livecraft-app.log`): backend restarts (`boot`/`shutdown`), slow or failed snapshots, and event-loop lag around the same time.

Known Livecraft limits: a running compaction's start time lives in backend memory, so a backend restart (for example the dev watcher reacting to edits) loses it until the compaction ends; and a run record that arrives after a client already holds the compaction card appears on the next full snapshot.
