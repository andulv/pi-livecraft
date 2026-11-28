# Compaction behaviour in real sessions

Point-in-time observations, not a contract. Pi behaviour and configuration are described in [Pi compaction](/docs/PI-COMPACTION.md). Intent: observe with the compaction card and telemetry before changing anything.

## 2026-11-28: scifi session, local model

Session `~/.pi/agent/sessions/--home-anders-scifi--/2026-11-28T12-33-00-312Z_de228386….jsonl`. Model `llama.cpp/qwen3.8-flash-next-iq3_s`: 262,144-token window, `maxTokens` 16,384, reasoning `high`. Settings: reserve 16,384, keep recent 40,000. Pi 1.6.1.

### Timeline (UTC)

| Time | Event |
|---|---|
| 23:21:18 | A prompt at 257k context (threshold 245.8k) starts threshold compaction |
| 23:26:42 | Fails after 5.4 min: "generation hit the token cap and the summary is incomplete". Pi then runs the queued prompt at full context |
| 23:27:05 | Reply stops with `length` after 811 tokens (window full); Pi omits it and starts overflow recovery |
| 23:27:53 | Overflow compaction cancelled after 48 s (Pi does not record by whom) |
| 23:28:51 | Next prompt overflows again (808 tokens); threshold compaction starts |
| 23:28:58 | Manual `/compact` aborts it after 7 s |
| 23:35:44 | Manual compaction succeeds after 6.7 min; next request uses about 68k context |

All four attempts had identical input (same SHA-256): 291 messages, split turn with a 35-message prefix, 245k + 39k characters sent, a 27k-character previous summary, 244k characters of thinking dropped. Failure versus success was output variance alone.

### Growing summaries

| Compaction | Summary chars | History part | Split-turn part | Output tokens |
|---|---|---|---|---|
| 13:46 | 9,736 | 8,614 | 1,092 | 5,889 |
| 18:50 | 26,953 | 24,104 | 2,819 | 13,611 |
| 23:35 | 50,059 | 44,124 | 5,905 | 20,624 (two requests) |

Each update re-emits the whole summary, and this model lengthens it instead of condensing it. The history request now needs about 11k output tokens before any reasoning, against a 16,384-token cap; llama.cpp reports no reasoning breakdown. Every compaction was a split turn because one user turn spans hundreds of tool calls.

### Failure chain

1. The summary plus reasoning exceeds `maxTokens` → compaction fails.
2. Pi still runs the queued prompt over the threshold → `length` stop (overflow).
3. Overflow recovery compacts the same input again, at 5–7 min per attempt on this model.

### Livecraft effects at the same time

- The dev watcher restarted the backend five times (23:20–23:33) for concurrent server edits. Pi was not interrupted, but the in-memory start of a running compaction was lost, and cold full snapshots took 5–28 s (one timed out after 31 s, up to 14.8 MB).
- Fixed in `1a6f00c`: a late `agent_settled` from the turn a manual compaction aborted erased the running compaction's start, and a cancelled attempt's card could adopt the running operation.

### Options noted, not decided

- **Model `maxTokens`**: raise for this local model if the server allows; directly lifts the cap.
- **Compaction reasoning level**: not configurable in Pi. Workarounds: lower reasoning before `/compact` (manual only); a virtual-model router for `reason: "direct"`; an extension that lowers and restores the level around `session_before_compact` (relies on undocumented ordering and adds two `thinking_level_change` entries per compaction); or an upstream `compaction.thinkingLevel` setting.
- **Summary growth**: focus text asking for a bounded summary; or a custom summarizer via `session_before_compact`.
- **Start-time durability**: keep the running compaction's start outside backend memory (manager, or a start record from the telemetry extension).
- **Failure guidance**: on a "token cap" failure, the card could point to the output limit and reasoning level.
