# Session metadata cache

Caches the rarely-changing metadata that snapshot assembly would otherwise re-fetch or
re-read on every warm settle. Implements plan task B4 with the freshness policy recorded
here; the policy table is the contract — code changes to the policy update this file first.

## Policy table

| Item | Key | Source | Dependencies | Invalidation triggers | Fallback expiry | Acceptable stale | Max retained | Cleanup owner |
|---|---|---|---|---|---|---|---|---|
| Models | `models:<sessionId>` | `get_available_models` RPC | loaded model set | state model change (deps mismatch); manager disconnect/reconnect; session exit/reassignment | 60 s | until the next snapshot for that session | 20 sessions (LRU) | cache LRU + lifecycle hooks in `server/backend.ts` |
| Commands | `commands:<sessionId>` | `get_commands` RPC | none observable | manager disconnect/reconnect; session exit/reassignment | 60 s | until the next snapshot | 20 sessions (LRU) | cache LRU + lifecycle hooks |
| Thinking levels | `thinking:<sessionId>` | `get_available_thinking_levels` RPC | model (deps string) | model change; manager disconnect/reconnect; session exit/reassignment | 60 s | until the next snapshot | 20 sessions (LRU) | cache LRU + lifecycle hooks |
| Fork messages | `fork:<sessionId>` | `get_fork_messages` RPC | current active conversation | no persistent result; concurrent reads share one in-flight call | none | none | 20 session in-flight keys (LRU) | `MetadataCache.loadFresh` |
| Prompt templates | `templates:<sessionId>` | `loadPromptTemplates` disk read | template files | `savePromptTemplate` invalidates the `templates:` prefix; manager disconnect/reconnect; session exit/reassignment | 60 s | until the next snapshot | 20 sessions (LRU) | cache LRU + save route + lifecycle hooks |

## Conversation history cache

`server/session-history.ts` keeps one more per-session value that the metadata cache cannot hold:
the rebuilt conversation, so a warm snapshot does not ask Pi for the whole session file.

| Item | Key | Source | Dependencies | Invalidation triggers | Fallback expiry | Acceptable stale | Max retained | Cleanup owner |
|---|---|---|---|---|---|---|---|---|
| Conversation history | session id | `get_entries` full read, then `get_entries since <entry id>` | Pi entry ids are append-only and durable for the life of the session file | session exit/reassignment; manager disconnect/reconnect; a tail whose active chain does not walk back to the stored cursor (fork, tree move, compaction); an entry id Pi rejects | none — the tail read is current Pi data | none | 8 sessions and 96 MiB of conversation payload (LRU) | cache LRU + lifecycle hooks in `server/backend.ts` |

- The stored cursor is the `leafId` of the last read; the next read takes entries strictly after it,
  walks them back from the new leaf, and appends only when that walk reaches the cursor.
- Thinking level and response-controls state are carried across the cursor because Pi records them
  as separate entries that can sit before it.
- A rejected cursor, an unresolvable chain, or a missing cursor is not an error: the loader reads the
  full entry list again and replaces the history.

Not persistently cached: `get_state`, `get_entries`, `get_session_stats`, and
`get_fork_messages` — they must stay fresh (plan B4.1). Concurrent fork-message reads still share
one in-flight execution. Nothing here reduces Pi-side `get_entries` reads.

## Mechanics

- Loads are combined per key; concurrent snapshots share one in-flight fetch.
- Failed loads are never cached; the next request retries.
- An invalidation during an in-flight load blocks repopulation via per-key generations.
- Entries evicted by LRU beyond `maxSessions` (default 20), so sessions that stay live for
  days remain bounded.
- Backend restart starts empty; the cache is memory-only and content-free to this module.

## Measured effect

Warm-delta snapshot payloads fell from ~200 KB (metadata re-sent every settle) to
kilobytes; stage `templatesMs` drops to ~0 on cache hits. Coverage:
`test/metadata-cache.test.ts`.
