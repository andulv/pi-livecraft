# Subagent lifetime

Two changes to `pi-extensions/shub-agents/`, from the 2026-12 audit of 1,634 child sessions:

1. Everything a one-shot run starts dies with it.
2. The browser agent can be kept for several messages from the main agent, under bounds.

## Status

Part 1 is implemented and verified end to end (a real `subagent_browser` call leaves no
browser, profile directory, or socket behind). Part 2 is decided in outline below; its two
open points are at the end.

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

- A kept run does not get the PID namespace, which would end everything at exit. It runs in a
  systemd scope instead, `livecraft-<childSessionId>-<token>.scope`, created by
  `systemd-run --user --scope` (the mechanism main sessions already use). The scope outlives
  the run while any member remains, so the browser daemon and its Chrome stay.
- A follow-up spawns Pi plainly and writes its pid into the scope's `cgroup.procs` (verified to
  work), so the run sits among the processes it is continuing with. If the scope is gone because
  nothing survived, the follow-up creates it again.
- The kept session ends, and with it every process in the scope, when a follow-up runs with
  `keep_open: false`, when it is idle for the timeout, or from the process panel: the scope is
  named after the child session, so the panel lists the processes under a row for that
  subagent and **End processes** reaches them.
- A follow-up resumes the child's persisted session (`pi --session-id <id>`; verified to recall
  earlier turns), so context carries over without a resident agent process. The runner
  generates the child session id up front so the scope name is known before the first run.
- The idle timer lives in the parent Pi process. If that process exits first, the scope stays
  until a follow-up, the panel, or the browser's own idle timeout ends it.
- Follow-up prompts tell the child that its browser is already open (it must `goto`, never
  `open`, which replaces the browser) and to re-snapshot, since refs from an earlier run are
  stale.

Tool surface, shared by the framework and declared per agent (`keepable: true`, as `images:
  true` declares image paths). Only the browser agent declares it for now:

| Call | Behaviour |
| --- | --- |
| `{ url, task }` | One-shot run under part 1; everything it started dies with it |
| `{ url, task, keep_open: true }` | The run's processes stay; the result names the session |
| `{ session, task }` | Resumes that session among its still-running processes; `url` optional |
| `{ session, task, keep_open: false }` | As above, then the scope is ended |

Linux with a systemd user session only; elsewhere `keep_open` is refused with a message that
says why, and the one-shot form still works.

## Open points

1. Whether a kept session needs a cap. Each call is one more turn in the child's conversation, so
   its context and cost grow with every follow-up. Options: no cap, with the turn count and
   cumulative tokens shown in each result; a turn cap after which the runner refuses and says
   to start a new session; or a context-size cap, which measures the thing that actually
   degrades. Recommended to start without a cap and with the counts shown, in the spirit of
   trying `false` first.
2. The idle timeout: 15 minutes.

## Decisions taken

- `keep_open` defaults to `false` on every call; nothing is implied on follow-ups.
- No persistent browser profile for now; a reopened browser starts signed out.
- A kept run keeps all of its processes, not only the browser.

## Acceptance criteria

- Part 1: with namespaces available, a run's `setsid` daemon and background jobs are gone when
  `runShubChild` settles; timeout and abort still end Pi within the grace period; without
  namespaces, behaviour is today's plus the group SIGKILL on exit.
- Part 2: a kept browser survives its run and a follow-up attaches to it with the earlier
  turns in context; the cap and the idle timeout are enforced; the panel lists the browser
  under the parent session.
