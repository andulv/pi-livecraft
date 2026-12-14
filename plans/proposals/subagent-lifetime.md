# Subagent lifetime

Two changes to `pi-extensions/shub-agents/`, from the 2026-12 audit of 1,634 child sessions:

1. Everything a one-shot run starts dies with it.
2. The browser agent can be kept for several messages from the main agent, under bounds.

## Status

Implemented and verified end to end on 2026-12-14. Part 1: a real one-shot `subagent_browser`
call leaves no browser, profile directory, or socket behind. Part 2: a run with
`keep_open: true` left its browser running after its parent process exited (Chrome 21 → 31
processes, browser marked with the child session id); a follow-up with `session` attached to it
without reopening and recalled the earlier turn; with `keep_open: false` it then ended
(back to 21, no profile leaked). Open: whether a cap is needed (none for now, counts are
shown), and a scope per kept session for processes that clear their environment.

## Problem

- All 83 `subagent_browser` runs opened a Chrome; 15 ever closed it. Reproduced: a run leaves
  the Playwright CLI daemon and its Chrome processes (about 1 GB) behind; a headless daemon
  idles out only after an hour, and SIGKILL-style teardown leaks its temporary profile.
- `runner.ts` kills the child's process group only on timeout or abort. A normal exit leaves
  background jobs, and a daemon that calls `setsid()` leaves the group before that anyway.
- Follow-ups are common: 47% of browser calls are a second call to the same agent within ten
  minutes, up to 19 per parent session, and transcripts repeat the same 10-call setup three
  times because nothing survives a run.

## Part 1 — a run's processes die with it

Verified on 2026-12-14 (Fedora 44, util-linux 2.41):

| Check | Result |
| --- | --- |
| Real `playwright-cli` + Chrome inside `unshare --user --map-user=… --map-group=… --pid --fork --mount-proc` | Runs as uid 1000 with the sandbox on; `playwright-cli list` outside sees it, so the Browser pane can watch |
| Child exits normally | Kernel kills the namespace: daemon 1 → 0, Chrome 20 → 10, no cleanup code |
| SIGTERM to the process group during a tool call | Pi exits within 2.5 s (it installs a SIGTERM handler), `unshare` exits with it |
| SIGKILL to the process group | Everything ends at once |
| `--kill-child` | Only fires on `unshare`'s own death, not on SIGTERM, so it is not used |
| SIGTERM to a namespace init without a handler | Ignored by the kernel; the runner's force path covers that case |

Design, all in `runner.ts`:

- `namespacedChildCommand(piExecutable, args, uid, gid)` wraps the child argv as
  `unshare … -- pi …`; the `--` keeps `unshare` from reading Pi's flags as its own.
- `pidNamespacesAvailable()` is answered once per parent process: Linux, a uid, and a probe
  namespace that is created and released. `PI_SHUB_PID_NAMESPACE=0` forces the plain spawn.
- Termination is unchanged: the runner still signals the process group, SIGTERM then SIGKILL.
- On every exit path the runner also sends SIGKILL to the group once the child has closed. In a
  namespace that is a no-op; without one it ends the background jobs a run left behind, though
  not a daemon that left the group.
- The browser agent's prompt no longer promises to leave tabs open; evidence is what the run
  saved and returned.
- A child with a shell closes its browser session on exit (`browser-cleanup.ts`), so the
  normal path leaves no Chrome profile directory or stale socket either; the SIGKILL force path
  is the one case that can.

Costs: the force path leaks Chrome's temporary profile directory under `/var/tmp` and a stale
socket file that `playwright-cli list` ignores; `ps` inside the child sees only its own
processes; orphans stay zombies until the run ends. Linux with unprivileged user namespaces
only, which Chrome already requires here.

## Part 2 — a subagent the main agent keeps

A kept run is not torn down. Everything it started — its browser, a dev server, anything —
stays running for as long as the kept session is open, and a follow-up run joins the same
processes. Decided so far: `keep_open` defaults to `false` on every call; no persistent
browser profiles for now.

Mechanism:

- A kept run is simply not torn down. It gets no PID namespace, and the runner skips the
  group SIGKILL on exit, so everything the run started keeps running exactly as it did before
  part 1 — which was the leak for one-shot runs and is the point here.
- A follow-up spawns Pi again with `--session-id <childSessionId>` and no teardown. It finds
  the browser by its session name through the Playwright CLI socket; it never runs `open`,
  which would replace the browser and lose its state.
- Ending a kept session (`keep_open: false` on a follow-up, or the idle timeout) needs a
  handle, because by then its processes are no longer anyone's children: the Playwright daemon
  was adopted by the reaper. Two handles cover it without any cgroup: the browser is closed by
  name (`playwright-cli -s=<name> close`), and anything else the run started carries the child
  session's environment marker, so the backend's existing "end a session's processes" route
  ends it. That route today signals only scope members; it is extended to include the
  processes that carry the session marker, which also makes **End processes** work for
  sessions without a scope. The extension calls the route over loopback the way
  `user_terminal` does.
- What this does not cover is a process that cleared its environment and is not the browser.
  A systemd scope would cover it; it is not needed to try this and stays a follow-up.
- A follow-up resumes the child's persisted session, so context carries over without a
  resident agent process. The runner generates the child session id up front so the browser
  name is known before the first run.
- The idle timer lives in the parent Pi process. If that process exits first, the processes
  stay until a follow-up, the panel, or the browser's own idle timeout ends them.
- Follow-up prompts tell the child that its browser is already open and to re-snapshot, since
  refs from an earlier run are stale.

Tool surface, shared by the framework and declared per agent (`keepable: true`, as `images:
  true` declares image paths). Only the browser agent declares it for now:

| Call | Behaviour |
| --- | --- |
| `{ url, task }` | One-shot run under part 1; everything it started dies with it |
| `{ url, task, keep_open: true }` | The run's processes stay; the result names the session |
| `{ session, task }` | Resumes that session among its still-running processes; `url` optional |
| `{ session, task, keep_open: false }` | As above, then the scope is ended |

Everywhere the one-shot form works; nothing about keeping needs systemd.

## Open points

1. Whether a kept session needs a cap. Each call is one more turn in the child's conversation, so
   its context and cost grow with every follow-up. Recommended: no cap for now, with the turn
   count and cumulative tokens shown in each result, in the spirit of trying `false` first.
2. The idle timeout: 15 minutes.

## Decisions taken

- `keep_open` defaults to `false` on every call; nothing is implied on follow-ups.
- No persistent browser profile for now; a reopened browser starts signed out.
- A kept run keeps all of its processes, not only the browser, and needs no systemd for it.

## Acceptance criteria

- Part 1: with namespaces available, a run's `setsid` daemon and background jobs are gone when
  `runShubChild` settles; timeout and abort still end Pi within the grace period; without
  namespaces, behaviour is today's plus the group SIGKILL on exit.
- Part 2: a kept browser survives its run and a follow-up attaches to it with the earlier
  turns in context; the cap and the idle timeout are enforced; the panel lists the browser
  under the parent session.
