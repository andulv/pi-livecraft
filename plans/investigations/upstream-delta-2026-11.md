# Upstream delta — what `sebastienservouze/pi-livecraft` has that we do not

Investigation, 2026-11-30. Baseline: our fork merged upstream at `434d9839` (2026-08-12, documented in `docs/ANDULV-FORK-FEATURES.md`). Upstream `main` compared at `8a24793e` (2026-11-29).

## 1. The real size of the delta

- `git log main..upstream/main` reports **727 commits**, but upstream force-pushed and rewrote its history after our merge: **none** of those 727 hashes is an ancestor of our `main`, yet `git cherry` finds an identical patch for **599** of them in our tree (the pre-rewrite commits we merged on 2026-08-14).
- The genuine delta is **128 commits** (`git cherry -v main upstream/main | grep '^+'`). Of those, **23 are README/badge/demo/licence/attribution noise** (2026-07-21 → 2026-08-02 and 2026-11-02).
- The remaining **~100 functional commits** are almost entirely one sprint, **2026-11-22 → 2026-11-29**, plus two stragglers from August (session pinning, Windows support).
- Only **4 of 128** cherry-pick cleanly onto our `main` in isolation (`10d61afb`, `bc53e81d`, `1fd4893b`, and a demo-gif deletion). The reason is uniform: every feature wires into `src/App.tsx`, `src/features/composer/Composer.tsx`, `src/features/conversation/useConversationRuntime.ts` / `Conversation.tsx`, or `workspace.css`, all of which we have reshaped. The feature logic itself lives in **new files** that we do not have (miss-counts in the tables below), so these are **ports of new modules plus a small hand-written integration**, not cherry-picks.
- Upstream added exactly **one** npm dependency in the whole delta: `mermaid ^12.3.0`. Everything else (dictation, plan, folder picker, tab badge) is dependency-free.

## 2. Groups, ordered by relevance to us

Relevance legend: **A** = portable feature we lack, recommended · **B** = we already have it (or upstream is behind us) · **C** = design conflict with our fork · **D** = cosmetic / optional · **E** = ignore.

### A1. Plan panel — `update_plan` tool + panel above the composer (relevance A, ~36 commits, ~1,100 lines)

Upstream README: `src/features/plan/README.md`. `pi-extensions/plan.ts` registers an `update_plan` tool (2–8 steps, ≤120 chars each, one `in_progress`, statuses pending/in_progress/completed/skipped) and adds a short `planning` section to the system prompt so models adopt it. Every accepted call replaces the whole plan. The normalized plan travels in the tool result's `details`, which Pi already persists in the session and forwards in `tool_execution_end` — so **no server route, no manager change, no backend cache**.

What the user sees: a panel above the composer with `1/n` header, per-step timers that only run between `agent_start` and `agent_settled`, fold state kept per plan identity; when the plan completes the panel moves into the conversation right after the final `update_plan` call; a plan Pi left unfinished settles as `paused` and is cleared by the next user turn. The extension also nudges Pi: rejects a plan that abandons an unfinished one (`abandonsActivePlan`), reports a stalled plan back once after N tool calls without an update, and reminds Pi once before settling an unfinished plan.

Files to port (new): `pi-extensions/plan.ts` (194), `shared/plan.ts` (150), `shared/plan-clock.ts` (109), `src/features/plan/{plan-state.ts 292, PlanPanel.tsx 237, plan-clock-store.ts 32, plan.css, README.md}`, `test/plan.test.ts`. Integration: `server/pi-process.ts` (extension path), `useConversationRuntime.ts` (read `tool_execution_end`, `agent_start`/`agent_settled`), `Conversation.tsx` (historical panel after final call), `App.tsx` (live panel placement).

Relation to our fork: complementary. Our `src/features/plans/` reads Catherder **plan folders** (macro, file-based, one folder per tab); upstream's is a live **micro-plan of the current task** owned by the model. Both can coexist; naming collision to avoid (`features/plans` vs `features/plan`).

Commits: `8241641e` (base, 17 files) `6ddf31fe` `730d7c74` `996aaf64` `d117997c` `a4655f14` `c9d8a6e0` `d92b2b27` `8033aa68` `9c699248` `185c1e4d` `bc53e81d` (clean: supersede stale `running` session refresh after settle — plan-adjacent, 4 lines) `235e9342` `fdc1f74a` `86483ef8` `35fc58bd` `c4b105ee` `6d51c045` `59dbc2e1` `971025ff` `3ebda12e` `4f0b8723` `2f8a401d` `d7e790b9` `0b12ae94` `fe79bdd7` `21c6b61d` `92f51e90` `816d054e` `301b05f7`; cosmetics `243b37a8` `9a748ff1` `739f7e51` `049af891` `d7f47226` `fcf7bb69` `614af43d` (ask-question dialog actions).

### A2. Browser tab attention badge (relevance A, 5 commits, 115-line new file)

`src/features/notifications/tab-attention.ts`: `setBaseFavicon(href)` records the themed favicon; `setTabAttention(bool)` draws a Discord-style red dot on a canvas over it and swaps the `link[rel=icon]`; only when `tabUnwatched()` (`document.hidden || !document.hasFocus()`); title is deliberately left unchanged; badge stays until the finished session is opened. `10d61afb` cherry-picks cleanly on our `main`.

Fit: our `src/features/workspace/project-tab.ts` already owns a project-coloured favicon in `App.tsx:129,219` — call `setBaseFavicon(projectFaviconHref(color))` there and the badge composes over it. Trigger: agent settle of a session that is not the open one, or open one while unwatched.

Commits: `10d61afb` (clean) `e2ae45bb` `86781143` `708edf8e` `82b4f69e`.

### A3. Interrupt mode (relevance A, 1 commit, 3 files + test)

`2b7ef76d`: `BehaviorSelect` gains `interrupt` beside `steer`/`followUp`; `interrupt` sends `abort`, waits for Pi idle, then sends a plain `prompt`. Our `BehaviorSelect.tsx` is the pre-change version (steer + disabled Queue), so this ports almost verbatim: `composer-utils.ts`, `selects/BehaviorSelect.tsx`, `Composer.tsx`, `test/composer-commands.test.ts`, `docs/HOW-TO-COMPOSER.md`.

### A4. Git widget: syntax-highlighted inline diffs (relevance A, 5 commits)

Upstream `src/features/git/GitDiff.tsx` (49 lines) renders parsed hunks through a shared `src/components/CodeLines.tsx` line renderer (`codeLanguageForPath` → Prism), with collapsed "N unmodified lines" gaps and word-level highlights. Same component is reused for the **edit tool call diff** (`ToolCallEditDiff.tsx`). Diffs expand inline beneath each file row, and unpushed commits expand to a diff too.

Our widget already has Changes/Outgoing/History tabs, virtualised `GitFileList`, line-numbered textual diffs, and unpushed-commit expansion — the gap is **syntax colouring** and a shared diff component. We have no `CodeLines`; port it or adapt `GitDiff` to our `CodeHighlighter.tsx` (PrismLight). Our `ToolCallEditDiff.tsx` has word-level segments but no syntax colours.

Commits: `3f84b819` `6469de75` `e410e24f` `c3e5bd75` `04ef5123`.

### A5. Native folder picker (relevance E for this fork — server deployment)

`server/features/folder-picker/folder-picker.ts`: Linux `zenity` → `kdialog` → `yad`; WSL tries Windows PowerShell dialog first and converts with `wslpath`; native Windows uses a constant PowerShell `FolderBrowserDialog`; macOS `osascript choose folder`. Per upstream's own README the dialog "always opens on the machine running the backend, never on a remote client". This fork targets server deployment accessed only through the web interface, so the dialog would appear on the server, not the user's screen. Not a port candidate; the same applies to upstream's other desktop-side "open" actions. Commits: `ea46c94a` (contains the capability) `fc8de45c` (WSL).

### A6. Reload a live session — **DONE** (ported 2026-12-02: `d822ce63`, route/client/UI wiring in `cc309452`)

`e5d144ca`: context-menu action that **replaces the Pi process with a fresh one resuming the same persisted history**, so Pi code or extensions changed on disk are reloaded without losing the conversation. Manager refuses while streaming, compacting, or waiting for a UI answer. We had no such verb in `server/manager.ts` (we have archive/rename and idle reaping, but no explicit restart). Ported: `reload` manager action (`reloadSession`, `startSession(summary, { reuse })`), `POST /api/sessions/:id/reload`, `reloadSession` in `api.ts`, `reloadManagedSession` in `useWorkspaceSessions.ts`, `handleReloadSession` in `App.tsx`, **Reload session** in the session context menu beside **Kill process** (live rows only, no confirmation, toasts on refusal), docs (`MANAGER-LIFECYCLE.md`, workspace README, DATA-FLOW row), and the ported test *"reloads a session in a fresh Pi process"*. Not ported: a palette-command entry and a visible "reloading" row state (possible follow-up).

### A7. Mermaid diagrams in conversation Markdown (relevance A−, 2 commits, 135 lines + dep)

`src/features/conversation/MermaidBlock.tsx` lazy-loads `mermaid ^12.3.0` on first diagram, renders in `Markdown.tsx`, compact by default with zoom controls. Only new dependency upstream took. We render `.reladraw` diagrams (`server/features/diagram/`) and expose Pi's own `markdown.mermaid` setting but do not render Mermaid ourselves. Worth it because models emit Mermaid by default; cost is a large lazy chunk.

Commits: `1de2e9e5` `49f42d72`.

### A8. Local dictation (whisper.cpp) (relevance A for this fork — server deployment)

**Split: recording in the browser, transcription on the server.** `src/features/composer/composer-dictation.ts` (109) records via `getUserMedia` + `MediaRecorder` at 48 kbit/s and uploads the finished clip as base64 JSON (≤3 MB ≈ 8 min) to `POST /api/sessions/:id/transcription`; `server/features/dictation/transcription.ts` (368) converts it with `ffmpeg` to 16 kHz mono WAV and runs `whisper-cli`/`whisper-cpp`/`main` (`PI_LIVECRAFT_WHISPER_BIN`) with a ggml model (`PI_LIVECRAFT_WHISPER_MODEL` or `~/.local/share/pi-livecraft/models/ggml-{tiny,base,small}.bin`, downloadable via `POST /api/transcription/model`). `GET /api/transcription` reports the **server's** prerequisites; `DictationSetupDialog.tsx` shows them. No streaming: one clip, one transcription, CPU load on the server. The session id only scopes the optional **cleanup** pass (a disposable Pi process, `dictation-cleanup-system.txt` read per request, off by default).

Server-deployment requirements: (1) HTTPS — `navigator.mediaDevices` does not exist in insecure contexts, so over plain `http://<server>` the mic button reports unsupported; (2) our fork's `server/backend.ts:786` sends `Permissions-Policy: … microphone=()` (upstream has no such header) — change to `microphone=(self)`; (3) `whisper.cpp` + `ffmpeg` + a model on the server; (4) put `POST /api/transcription/model` behind the same auth as the rest of the API. Commits: `1fe059ce` `054536f2` `c12e9b43` `383e9a90` `5460b3cb` `d9cdf95f` `c369275b` `d8c37cb9` `3e51018c`.

### A9. Goal mode (relevance B, 7 commits — net small)

After `17b38413` Livecraft only arms the next message as `/goal <objective>` for the external [`pi-goal`](https://github.com/Michaelliv/pi-goal) extension, shows a `GoalBanner.tsx` read from `pi-goal-event` custom messages, and sends `/goal resume`/`/goal clear`. The in-house "goal verification loop" (`1c7d9907`, `f812e20c`) was **replaced** by that delegation. Only valuable if we want to depend on `pi-goal`; the integration is ~150 lines. Commits: `1c7d9907` `f812e20c` `efe47935` `ba12de76` `17b38413` `831fc1ab` `8a24793e`.

### B. Already have (own implementation) or upstream has since removed — skip

| Upstream commit(s) | Upstream change | Our state |
|---|---|---|
| `1bf04068` `62ecbe21` | Close idle Pi processes + resume after idle shutdown | **DONE** — `0545cf96` (close: any idle process past `PI_LIVECRAFT_IDLE_SHUTDOWN_AFTER_MS`, floor only governs reuse, pre-release `get_state` check) and `4f7459a9` (resume: a `prompt` to a closed session resumes it under the same id before delivery; reopening keeps the id; other commands fail fast). Before these, we only released processes beyond a hard-coded floor of 3 per workspace (`pickIdleReapableSessions` surplus), which kept up to 3 × workspaces processes alive forever (observed 2026-12-02: 8 idle processes across 5 workspaces, 1.8–18.7 h idle, ≈1 GB RSS), and a message to a closed session failed with "Pi session has exited". Differences kept on purpose: 30-min default instead of 10, 1-minute sweep instead of an exact timer, resume only on `prompt` (upstream resumes on any command). |
| `aba246ce` | Warn on context at 50 %, alert at 75 % | **Ahead.** `composer-utils.ts:78–88` has five tiers (20/40/60/80/90 → weak/warning/strong/critical/danger). |
| `a5d479fb` `ce68d604` `e946024f` `60e63b73` | Favourite models in picker | **Have.** `selects/model-favorites.ts`; picker rebuilt around providers. |
| `802c6ecd` | Tell apart same-named models | Likely covered by provider-grouped picker — verify with two providers exposing the same model id. |
| `02a7baa4` | Fetch agent options on demand | **Have.** `Composer.tsx` `onRequestAgentOptions`. |
| `09a28999` | Persistent session pinning | **Have** (project-pinned sessions). Upstream itself **removed** pinning in November (CHANGELOG "Removed"). |
| `c7565745` | Native Windows support (#6) | **Have** (`28645be1`, same subject). |
| `e1a11f85` | Render older history on demand | **Have** the August version (`d391ad52`: `conversationHistoryStart`, `nextHistoryBatchSize`, `loadOlderHistory`). November adds `shouldRevealOlderHistory` (≤50 px from top), a prepend scroll anchor and `user-message-anchors.ts` — minor refinement, only needed if we take the rail. |
| `ee2549b5` `530e5b1b` | Add, then remove, a "second opinion" tool | Net zero at HEAD. Our `subagent_consultant` covers it. |

### C. Design conflict — upstream's multi-workspace sidebar (~22 commits)

Upstream replaced "one main workspace" with a sidebar that lists **every workspace folder as a collapsible section** with its sessions, a `New workspace` dialog (native folder picker, recent workspaces, typed path fallback) that creates a session in any folder, a `Search workspaces` filter, three most-recent sections unfolded and older ones collapsed (layout persisted), and the active workspace following the selected session (Git, todos, quotas, terminal follow it). It touches `server/pi-session-store.ts`, `shared/types.ts` (sessions carry their workspace), `todo-store.ts` (todos per workspace), `workspace-groups.ts` (167 lines, new), `WorkspaceSidebar.tsx`, `NewSessionDialog.tsx`, `useWorkspaceSessions.ts`, `workspace.css`.

Our fork deliberately moved the other way (`docs/ANDULV-FORK-FEATURES.md` §1): Git **projects** as the top level, worktrees as workspaces, project home page, URL routing per project, project-aware titles/favicons. Wholesale port is not realistic or wanted. What is worth harvesting from this group: the **native folder picker** (A5), the **search field** pattern, **"three most recent unfolded, older collapsed, layout persisted"**, and possibly a cross-project session switcher if the project pages ever feel too far apart.

Commits: `ea46c94a` (33 files) `f9309187` (20 files) `d6628460` `4058cc96` `8599282c` `798dcc55` `2182f0d7` `19652749` `6754b4be` `003cc4f7` `40d9c431` `15f8caec` `7a7bdeae` `5dc57fc6` `65a663ad` `f9b5016a` `3f80faac` `58c2badb` `4d2ce5ac` (+ A5's `fc8de45c`).

**Message rail** (`01d1b504` 12 files, `7fbc2fc7`): gutter marks, one per user prompt, hover preview via shared Tooltip, click scrolls and highlights; hidden under 900 px. Overlaps with our Session Index widget (`src/features/session-index/`), different surface (in-thread gutter vs right-sidebar TOC). Optional / inspiration.

### D. Cosmetic polish — optional

`1fd4893b` (clean: tool-call blocks firmer accent), `8543c153` (trailing gap conversation↔composer), `614af43d` (keep ask-question actions visible, promote step buttons), plan-panel cosmetics listed under A1, `4d2ce5ac` (search field blends into sidebar). Take individually only if the visual matches our theme; all conflict on `conversation.css`/`dialogs.css`/`responsive.css` context.

### E. Ignore (23 commits)

README/demo/badge/licence/attribution/metadata: `858356ee` `2ad13d0e` `af9a753b` `0742566d` `5fc1b911` `09ab72f4` `a4791158` `637e83bc` `3b62c78c` `512b2517` `c68c5a4c` `de70ce38` `18aca90b` `4c3ba3bd` `277bd911` `f6e243ad` `492c40d7` `ae997113` `0f37544d` `3d81f0f6` `622af1bc` `03327411` `0022cb36`.

## 3. Suggested order of work

1. **Tab attention badge** (A2) — smallest user-visible win, first commit already applies.
2. **Interrupt mode** (A3) — three files, our `BehaviorSelect` is the direct predecessor.
3. ~~**Reload live session** (A6)~~ — **done** (`d822ce63`).
4. **Dictation** (A8) — the one upstream feature that is already client/server-correct; needs HTTPS + the `Permissions-Policy` change on our side.
5. **Git diff syntax highlighting** (A4) — port `CodeLines.tsx` + `GitDiff.tsx`, reuse in `ToolCallEditDiff`.
6. **Plan panel** (A1) — biggest, most self-contained (new files; four integration points). Decide the name beside our `features/plans`.
7. **Mermaid** (A7) — by demand; must coexist with the `reladraw` skill.
8. Goal mode (A9) only if `pi-goal` becomes a dependency we want. Folder picker (A5) is out: it opens on the backend host.

Validation per port: the focused test each upstream module ships (`test/plan.test.ts`, `test/dictation.test.ts`, `test/folder-picker.test.ts`, `test/composer-commands.test.ts`, `test/git-sidebar.test.ts`), ported alongside.

## 4. Local upstream checkout (kept for comparison and future ports)

`upstream/main` is checked out as a **git worktree of this repo** at `../pi-livecraft-upstream`, on
local branch `upstream-main` tracking `upstream/main`. It shares this repo's object store, so
`git log main..upstream-main`, `git diff main -- <path>` and cherry-picks between the two are instant.
It has its own `node_modules` (`npm ci`), and `main` cannot be checked out there (it is checked out here).

```bash
git cherry -v main upstream/main | grep '^+'                         # the 128
git show --stat <hash>                                                  # inspect one

# update the checkout to the latest upstream (from either worktree)
git fetch upstream && git -C ../pi-livecraft-upstream pull --ff-only
git -C ../pi-livecraft-upstream diff --quiet HEAD@{1} HEAD -- package-lock.json || (cd ../pi-livecraft-upstream && npm ci)

# run upstream beside our instance (ours: 5173 / 43121 / 43120; upstream: 5174 / 43131 / 43130)
cd ../pi-livecraft-upstream
PI_LIVECRAFT_BACKEND_PORT=43131 PI_LIVECRAFT_MANAGER_PORT=43130 \
PI_LIVECRAFT_TODO_STORE="$HOME/.pi-livecraft/todos-upstream.json" \
setsid nohup node_modules/.bin/concurrently --kill-others --names manager,backend,frontend \
  "node server/manager-supervisor.ts" "node --watch server/backend.ts" \
  "node_modules/.bin/vite --host 127.0.0.1 --port 5174 --strictPort" > /tmp/lc-upstream.log 2>&1 < /dev/null &

# stop it: the stack runs in one process group (setsid); find it through Vite's unique port
kill -- -$(ps -o pgid= -p "$(pgrep -f '^node node_modules/\.bin/vite --host 127\.0\.0\.1 --port 5174')")
```

Upstream's Vite config has no port variable, so `--port` is passed explicitly. The todo store defaults
to `~/.pi-livecraft/todos.json` and is shared by every checkout, hence the separate file. Pi sessions
are scoped by cwd, so the upstream checkout lists only its own sessions.

## 5. Observed running upstream (2026-11-30, local Qwen via llama.cpp, no cost)

Verified live in the Browser pane against `/tmp/lc-demo-repo`: workspace sections + search, New workspace dialog
(native button + typed path), inline syntax-coloured diffs and unpushed-commit expansion, dictation setup dialog,
context menu with Reload session, model picker with provider suffixes and ★, message rail, plan panel
(`update_plan` adopted on the first try; per-step timers; completed panel moved into the thread; the stalled-plan
reminder surfaced as a visible message), Mermaid blocks themed and scrollable with zoom controls, and Interrupt
(abort → new turn → `PONG`).

Gotchas seen while demoing: the default `PI_LIVECRAFT_IDLE_CLOSE_AFTER_MS` is **10 min**, so an untouched fresh
session is closed and shows a blunt "Pi has left the building 👋" notice until the next message resumes it; the
 Behaviour selector labels are "Steer — At the next tool boundary / Interrupt — Stop the current turn first /
Follow up — Once Pi stops"; user-global Pi skills (e.g. `reladraw`) leak into upstream sessions too; the local
model wrote plan steps in Chinese despite the English prompt. The tab badge cannot fire in the Browser pane
(the page reports visible + focused); it needs a desktop browser with the tab in the background.

Remove the checkout with `git worktree remove ../pi-livecraft-upstream && git branch -D upstream-main`.
```
