# Pi context editing and custom compaction

Research from 2026-11-30, not yet implemented. It covers how Livecraft could let users remove or reshape model context (images, large tool output, dead ends) without, or in addition to, Pi's default compaction. Pi facts were verified against Pi 1.6.1 (installed docs, types, and the bundle it runs). Current behaviour and configuration are described in [Pi compaction](/docs/PI-COMPACTION.md).

## Motivating case

GitHub Copilot (`mai-code-2`) rejects requests with `github-copilot API error (400): Exceeded maximum number of images (50) allowed in the request.` (three occurrences in `pi-livecraft-app.log`). Compaction recovers only because the summary drops every image before the kept point. The broader question is whether manual, targeted context changes are useful and feasible.

## Pi facts

### Messages and images

- Message parts: user `text | image`, tool result `text | image`, extension (custom) message `text | image`, assistant `text | thinking | toolCall`. No audio, PDF, or video parts; other files reach the model only as text, for example a tool result.
- Livecraft's composer attaches only pasted images (re-encoded as JPEG).
- Compaction's summary request drops images without a placeholder: `contentText` keeps only text parts, so an image-only message leaves no line at all. Kept messages keep their images.
- Pi estimates each image at 4,800 characters (about 1,200 tokens) for its cut point and context estimates.

### Changing context without compaction

| Mechanism | Effect | When an extension may use it |
|---|---|---|
| `context_edit` entry | Durable and branch-relative. `replacement: null` omits a user, assistant, tool-result, or custom message from model context; a non-null replacement swaps its content. The latest edit per target wins, so restoring the original content is another edit. Raw history, UI, exports, and accounting are unchanged. Pi's projection, estimates, and compaction respect it. | Only as boundary drafts returned from `turn_end` or `agent_before_settle` (the latter also runs on error outcomes). Allowed draft types: `custom`, `custom_message`, `context_edit`, `compaction`. |
| `context` hook | Rewrites the message list before every model request. Not persisted; Pi re-adds its prompt and tools. | Every request, including the first of a run. |
| `context_with_system` hook | Same, but owns the system prompt and tool declarations for that request. | Every request. |
| `message_end` result | Replaces a message as it is finalized (same role). | New messages only. |
| `ctx.newSession({ setup })` | Creates a new session whose `SessionManager` the extension can fill, for example as an edited copy. | Command handlers; the session id and file change. |

Not available: an RPC command or extension API that appends a `context_edit` while idle. `ctx.sessionManager` is typed read-only; at runtime it is the real manager, but calling its mutators bypasses Pi's in-memory context refresh and its contract.

Extension commands sent through RPC `prompt` run immediately, even while the agent streams; Livecraft already uses this for quotas and the environment report.

### Custom compaction

- `session_before_compact` runs for manual, threshold, and overflow compaction. It receives the preparation (messages to summarize, split-turn prefix, previous summary, file operations, tokens before, kept point, effective settings), all branch entries, focus text, reason, `willRetry`, and an abort signal.
- It may return nothing (Pi's default runs), `{ cancel: true }`, or `{ compaction: { summary, firstKeptEntryId, tokensBefore, usage?, details? } }`. A custom result chooses its own summarizer model (`ctx.modelRegistry`: `find`, `complete`, `getApiKeyAndHeaders`), prompt, reasoning level, input, and kept point.
- Extension summaries are saved with `fromHook: true`; Pi then stops carrying its file lists, and `details` belongs to the extension.
- Exported building blocks: `compact`, `generateSummary`, `generateSummaryWithUsage`, `prepareCompaction`, `findCutPoint`, `serializeConversation`, `convertToLlm`, `estimateTokens`. `compact(preparation, model, apiKey, headers, customInstructions, signal, thinkingLevel, …)` reproduces Pi's default with another model or reasoning level.
- `ctx.compact({ customInstructions, onComplete, onError })` starts a compaction from an extension, including while idle. Combined with `compaction.enabled: false`, an extension can own the trigger policy.
- Boundary drafts can append a `compaction` entry directly; `firstKeptEntryId: null` keeps nothing.
- `session_before_tree` offers the same control over branch summaries.
- Limits: a compaction replaces everything before the kept point with one text summary and sends kept messages unchanged. It cannot edit kept messages, keep selected older images, or change Pi's instruction texts piecemeal.

## Options

### Manual context edits

| Option | How | Idle and durable | Risk |
|---|---|---|---|
| 1. Public only | UI sends a private command; the extension records a pending edit (memory plus a hidden custom entry), applies it in the `context` hook, and appends real `context_edit` drafts at the next `turn_end` or `agent_before_settle`. | Effective on the next request; durable at the next boundary. | Until then Pi's estimates and its pre-prompt compaction check ignore the edit. |
| 2. Pi internals | Call the runtime `SessionManager.appendContextEdit`, then trigger a context refresh. | Yes. | Undocumented and mutating; breaks silently on Pi updates; contrary to the public-interface rule. Needs explicit approval and version gating. |
| 3. Upstream API | Ask Pi for `pi.appendContextEdits(edits)` callable while idle, or an RPC `edit_context`. Pi already has the internals (overflow recovery appends omissions and refreshes context). | Yes. | Depends on Pi maintainers. |
| 4. Edited session copy | `ctx.newSession({ setup })` writes a copy with edits applied, as pi-paster does for images. | Yes. | New session id and file; Livecraft must switch to it. |

Preferred direction: option 1 with commands shaped like the API requested in option 3, so only the extension's internals change later.

Edit actions Pi can express: omit a message, strip images to placeholders, shorten output, replace with a note, restore the original.

Constraints:

- Keep tool calls paired with their results; prefer replacing content over omitting one side.
- Editing an older message invalidates the provider's prompt cache from that point once.
- Edits are branch-relative.
- Pending edits apply only in Livecraft-launched sessions.
- A pending edit whose target is summarized away first is dropped.

Livecraft work: read `context_edit` entries in `server/session-snapshot.ts` (also exposing Pi's own overflow omissions, invisible today), mark edited messages, apply edits in the context breakdown, and add an editing view to the compaction dialog.

### Custom compaction modes alongside Pi's default

A Livecraft extension handles `session_before_compact` only for compactions it started from a dialog command (via `ctx.compact()`); everything else returns nothing, so Pi's default is unchanged.

| Mode | Before the kept point | Kept point | Model call |
|---|---|---|---|
| Strip images | Older messages as text, images as `[image removed: …]` | So the kept part holds at most N images | No |
| Trim output | Older text with large tool results shortened | Pi's | No |
| Drop selected | Older text without chosen messages | Pi's | No |
| Mechanical full | All history as text | Last turn | No |
| Pi summary with options | Pi's `compact()` with another reasoning level or model | Pi's | Yes |

"Pi summary with options" is the clean, public fix for compaction reasoning level, which Pi otherwise inherits from the session.

Risks:

- **Snowball:** a mechanical transcript becomes the next default compaction's previous summary under update instructions. Mark entries (`details.kind`) and summarize the transcript with first-summary instructions next time.
- **Small savings:** stripping images frees image tokens only; preview the effect before running.
- **Order:** the custom extension must load before `compaction-telemetry` so its result is recorded.

### Comparison

| | Custom compaction | Context edits |
|---|---|---|
| Idle and saved at once | Yes | Option 1: next request, saved at next boundary |
| Precision | Cut point and transformed older text | Per message, structure kept |
| Recent messages | Untouched | Editable |
| Undo | No | Yes |
| Public API today | Yes | Yes, with a gap |

They complement each other: custom compaction for bulk cleanup and summary options, context edits for targeted changes.

## Existing extensions and reference designs

Found by web research on 2026-11-30; versions are npm publish data and were not individually verified.

| Extension | Behaviour | Mechanism | Images |
|---|---|---|---|
| [pi-paster](https://github.com/beowulf11/pi-paster) | `/image-compress` forks into a new session with image blocks replaced by text summaries; `/prune` for images | Session copy | Yes |
| [pi-image-view](https://github.com/alchemistklk/pi-image-view) | Downscales pasted screenshots to 2000 px | Attachment intake | Size only |
| [pi-context-prune](https://github.com/championswimmer/pi-context-prune) | Replaces finished tool results with summaries; originals retrievable via `context_tree_query`; several trigger modes | Per-request filtering plus archive | No |
| [cprune](https://github.com/amutix/cprune) | Trims repeated, oversized, or stale tool output and old reasoning | Persist-time and prompt-time | No |
| [pai-acp](https://github.com/ranxianglei/pai-acp) | Model-driven compress and decompress tools; replaces automatic compaction | `context` hook | No |
| [pi-context](https://github.com/ttttmr/pi-context) | Checkpoints, timeline, compaction from a checkpoint | Session tree branches | No |
| [pi-rtk-optimizer](https://github.com/MasuRii/pi-rtk-optimizer) | Compresses each tool result on return | Tool-result rewriting | No |

Pi's own examples include `custom-compaction.ts` (Gemini Flash summarizer, own prompt) and `trigger-compact.ts` (compacts above 100k tokens); none remove images or edit context.

Other agents:

- **Anthropic API context management:** `clear_tool_uses_20250919` clears old tool call/result pairs server-side (keep, trigger, exclusions; reports applied edits); `clear_thinking_20251015` clears old reasoning.
- **OpenCode:** prunes before summarizing, keeping tool name and arguments and replacing output with `"[Old tool result content cleared]"`.
- **Claude Code:** clears old tool output, then auto-compacts.
- **Codex:** no separate pruning; truncates tool output when produced.

No surveyed tool offers manual, durable, user-selected edits of existing context; Livecraft would be first to combine them with a UI.

Conventions to adopt:

- Keep the tool call and its id; replace only the result.
- Replace removed content with a short placeholder naming what was removed.
- Report what an edit freed (count and tokens).
- Keep originals retrievable; Pi's `context_edit` already preserves them in raw history.

## Next steps when resumed

1. Decide between option 1 (public, with a gap) and filing option 3 upstream first; draft the Pi feature request with these use cases.
2. Prototype the "Pi summary with options" compaction mode; it is the smallest and removes the reasoning-level workaround in the compaction dialog.
3. Surface `context_edit` entries in the snapshot regardless, so Pi's overflow omissions become visible.
