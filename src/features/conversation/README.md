# Conversation

`useConversationRuntime` owns state for the selected Pi conversation: snapshots, streamed messages, steering queue reconciliation, activity, tool execution updates, observed durations, event sequences, and replay of snapshot `liveEvents`. It rejects stale snapshot responses and commits assistant and tool-execution stream updates together, at most once per animation frame and never more than once per 100 ms ([`live-update-scheduler.ts`](./live-update-scheduler.ts)), preserving event order. Automatic snapshot refreshes are deferred while the page is hidden. Returning to the selected session always starts one catch-up fetch, even if its stream missed every event; a recovered manager connection also fetches the selected session. The manager event socket is reopened with bounded backoff whenever it closes. These recovery fetches report bounded, content-free outcome and stream-age measurements to the app log, not per-event traffic. Snapshots reconcile transient activity and selected-session status against Pi's current streaming state when no newer event arrived during the fetch. Warm fetches send an entry-id cursor so the backend returns only appended messages; an empty delta reuses the previous messages array, leaving unchanged history un-rendered. Pending steering bubbles expose a retract action; because Pi's public `clear_queue` command clears both queues, the action restores unaffected steering and follow-up messages in their original order.

Pi persists failed provider responses as assistant messages with `stopReason: "error"`, often with no content. The thread keeps those messages visible, presents Pi's safe error message, and retries the preceding user prompt when one is available. In the selected conversation a failure therefore shows an inline "Provider error" card with a Retry button, and an in-flight auto-retry shows as the "reconnecting to the provider" activity. For failures in a non-selected session, the backend also broadcasts a `provider_failure` event (session plus safe model and message) that marks that session in the session list; see the [workspace session indicator](/src/features/workspace/README.md).

`App.tsx` keeps only cross-feature Pi effects such as session status, dialogs, Git refreshes, quotas, and notifications. Live and replayed events pass through that orchestration before reaching the runtime so their ordering and sequence deduplication remain consistent. The tab names the session it shows through `setManagerEventFocus`, so the backend withholds other sessions' stream deltas from its event stream; `tool_execution_end` still arrives for every session because it drives Git refreshes.

Pure protocol, reconciliation, and display rules stay separate:

- `tool-protocol.ts` interprets tool calls and execution updates;
- `message-reconciliation.ts` merges history with live messages;
- `message-display.ts` identifies protocol content visible in the thread;
- `tool-presentation.ts` and `tool-call-presentations/` describe tool-specific display;
- `event-sequence.ts` accepts new sequence numbers and rejects duplicates.
- `snapshot-gate.ts` decides when automatic snapshots may run and defers them while hidden.
- `snapshot-merge.ts` folds full and delta snapshot responses into the held snapshot.

History is mounted as a window, not in full. `Conversation.tsx` first renders the most recent complete user turns (`conversationHistoryStart`), then mounts one older batch only when the reader scrolls within a screen of the mounted top (`isNearHistoryTop`); the batch doubles with what is already mounted up to the cap in `nextHistoryBatchSize`, and the reader is returned to the message they were on before paint, because the browser's own scroll anchoring yields to a wheel scroll still in progress. The recent window is therefore the steady state: DOM, memory, and the work of each streamed commit do not grow with session length (Firefox measured about 15 KB of content-process memory per element). Navigating to an unmounted message still mounts everything first, and a window shorter than the viewport keeps loading until the conversation overflows. Offscreen entries skip style, layout, and paint through `content-visibility: auto` (`.conversation-history-entry`, sized by a remembered or placeholder height), so the cost of a frame follows what is visible; printing shows every entry. One consequence: the browser's find-in-page covers only mounted history.

Presentation follows the same ownership boundaries:

- `Conversation.tsx` assembles the thread and owns scrolling and navigation;
- `MessageCard.tsx` renders protocol messages, optional reasoning, and turn usage (including the model and reasoning effort behind each response);
- `ActivityIndicator.tsx` renders the current Pi activity;
- `CompactionCard.tsx` and `compaction.ts` own durable compaction cards plus the live start/retry/end lifecycle;
- `Markdown.tsx` owns Markdown and front matter rendering;
- `ToolCallCard.tsx` owns tool state, actions, and expansion;
- `ToolCallOutput.tsx` renders file previews and expanded output;
- `ToolCallEditDiff.tsx` renders edit diffs.

Styles are split by the same surfaces: `conversation.css` for the viewport and empty/loading states, `messages.css`, `tool-call.css`, `compaction.css`, `conversation-actions.css`, `activity.css`, and `conversation-motion.css`. Composer slash-command styles remain in `composer.css`.

Tool call display is simplified (messages only), semi-detailed (tool headers only; expanded calls show their full output with the existing scroll limits), or detailed (calls with their previews). Reasoning display is independent: expanded, live-only, collapsed, or hidden. Hidden reasoning does not render even its disclosure and suppresses reasoning-only message shells. Live-only is the default and expands only the current streamed response; completed reasoning stays behind a native disclosure. Manual expansion wins within the selected policy, and closed Markdown is not mounted until requested, keeping history rendering cheap. Turn metadata is independently shown for all assistant model calls, shown only for user-facing response messages, or hidden. Hidden mode skips turn-usage calculation as well as rendering the footer and separator. Modes that omit reasoning-only turn footers coalesce consecutive visible reasoning-only calls into one compact disclosure while keeping completed and live streams separate; adjacent reasoning parts inside one message coalesce under those modes. Response-only mode omits tool/reasoning-only calls and renumbers the visible response markers.

Compaction is a first-class conversation operation, not a tool call. `server/session-snapshot.ts` preserves the durable entry's timestamp, retained-entry id, token count, usage, and details alongside its summary; `CompactionCard` keeps the summary Markdown unmounted until the native disclosure opens. While Pi is compacting, `useConversationRuntime` folds public start/retry/end events into one transient card with trigger, stage, elapsed time, focused instructions, result, and error/abort state. The backend retains the last completed lifecycle with receipt times until a later compaction replaces it, so reconnects restore elapsed time instead of inventing a new start. No percentage is invented because Pi reports no intermediate percentage. The expanded card resolves current global/project compaction settings on demand; historical cards explicitly label those values as current rather than per-run; Pi does not persist the event-only estimated-after token count, which the historical card reports as unavailable. `/compact` with trailing text forwards that text as `customInstructions`.

## Tool call presentations

Tool calls are composed by `ToolCallCard` in `src/features/conversation/ToolCallCard.tsx`; previews and expanded results live in `ToolCallOutput.tsx`. The presentation is selected by `toolCallPresentation()` in `src/features/conversation/tool-presentation.ts`.

By default, the tool header exposes its full title on hover. Subagent calls show their mode, output limit, and full task input above streamed progress while running. Once the call is resolved, its status displays the character counts of its serialized JSON arguments (`↘`) and raw text output (`↗`); these values remain available to hover and screen readers. Codemode calls show the script as their expanded input, and list the calls the script made under a "Tool calls" header with live status glyphs (running, ok, error, cancelled), per-call duration and `models.*` cost, a fold for earlier calls, and a summed model-call total; the `Script completed|failed / Wall time / Output:` header is stripped from the displayed output. Nested calls never reach the model as tool calls, so they are rows in the codemode card, not separate cards. Code and text files show a four-line preview; CSV files show a bounded table preview; a click expands the full output. HTML, SVG, Markdown, and CSV files are rendered directly in the card (HTML in a sandboxed iframe, SVG as an image, Markdown via React-Markdown, CSV as a bounded table); a "View source" label toggles to syntax-highlighted code with line numbers. Format detection and the highlight-language allow-list (path extensions and Markdown fence names) come from the shared `shared/file-preview.ts` classifier the file pane uses too, so a format is registered in one place. The CSV table component (`CsvTable.tsx`) and its `.csv-table` styles are shared with the file pane as well; `parseCsvPreview` takes per-surface bounds and sniffs the separator (comma, tab, or semicolon) from the first line unless the caller pins one. Markdown previews and source views are capped at 380px with vertical scroll; CSV table previews are capped at 380px and CSV source views at 540px; HTML and SVG previews and their source views are capped at 540px.

Follow the [step-by-step guide](/docs/HOW-TO-TOOL-PRESENTATION.md) before adding a presentation. Add one only when a tool genuinely provides information that is easier to understand in another form.

## Contextual conversation actions

Messages and tool calls expose contextual actions through explicit composition rather than a registry. `DefaultMessageCard` in `MessageCard.tsx` owns actions on ordinary messages; `ToolCallCard.tsx` owns actions on tool calls. Both reuse the `.conversation-actions` styles in `conversation-actions.css`, which reveal actions on hover or keyboard focus and keep them visible on touch devices. Unknown custom messages rendered by `DefaultCustomMessage` do not currently expose this surface.

Action components are implementations, not the extension contract. `CopyButton.tsx` uses the browser Clipboard API, while `OpenFileButton.tsx` delegates to the local backend so the operating system can launch the file. Both report failures through `onError` and expose accessible labels through the shared `Tooltip` component.

- Text messages expose one copy action when `visibleText()` returns content.
- Forkable user messages expose an action that starts a Pi fork before that prompt, refreshes the
  active branch, and places Pi's returned prompt text in the composer for editing.
- Forkable user messages expose a two-step delete action that removes that prompt and everything
  after it (the fork whose history ends before the prompt) and places the removed prompt selected
  in the composer for one-keystroke removal.
- Tool calls always expose their serialized input (`↘`) and expose raw output (`↗`) once a result exists, including error results.
- Successful `read`, `write`, and `edit` calls expose an action that resolves relative paths from the session working directory and opens the resulting file, including absolute targets outside it.
- Pending calls have no output or file action. Directional markers distinguish copy actions without visible button text.

Follow the [conversation action guide](/docs/HOW-TO-CONVERSATION-ACTION.md) to add another action. Keep actions icon-only, keyboard-accessible, colocated with their owning content, and explicit in the relevant renderer. Do not introduce a registry unless actions need genuinely dynamic selection.
