# Conversation outline (session index)

Outline (directory `session-index/`) is a compact navigation list for the selected Pi conversation. An icon at the top right of the conversation opens it as a floating panel over the right edge of the chat viewport. Clicking outside, pressing Escape, toggling the icon, or navigating to an entry closes the panel.

It shows user turns and durable compaction checkpoints (not failed attempts) in chronological
order, so request boundaries and context resets remain easy to scan without listing every tool or
assistant response.

Each user message opens a turn. The entry also keeps the **final assistant response** of that turn as a muted, single-line preview — preferring its first Markdown heading, otherwise its first meaningful line — so a turn stays recognizable without listing every assistant message, tool call, or tool result. Turns still in progress (no assistant text yet) show no preview. Clicking an entry scrolls to and highlights the user message; the assistant response remains directly below it in the conversation.

Entries additionally summarize what the agent did during the turn: assistant turn count, tool calls (failures noted in parentheses), billed input and output tokens (input totals include cached reads, which are shown as a percentage), and the turn duration — shown in parentheses next to the entry's timestamp, formatted in minutes and seconds. Durations prefer the telemetry measured during the current Pi Livecraft run and otherwise fall back to the span between the user message and the turn's last recorded activity, so reopened sessions still show timings. The summary also lists the model and reasoning effort used, recorded at each switch point within the turn (`older → newer`).

A compaction entry uses the same chronological anchor and warning-colour marker as the compaction card. It shows persisted before-token and tracked-file counts when Pi recorded them, plus the timestamp. Clicking it scrolls to and highlights the corresponding compacted summary in the chat.

The outline derives its items directly from the current conversation snapshot. Each item retains the original message index and sends a `message` navigation target back to `App.tsx`; `Conversation.tsx` then mounts history as needed, scrolls to the matching entry, and highlights it. The outline makes no API calls and does not persist its open state.

Image-only and empty user messages remain represented with a clear fallback label. Until the selected session snapshot arrives, the outline displays a loading state instead of stale messages from a previous session.

`SessionIndexOverlay` owns popover state and outside-click dismissal; `SessionIndexWidget` owns panel presentation. `session-index.ts` owns the pure snapshot-to-entry transformation. Focused coverage: `test/session-index.test.ts`.
