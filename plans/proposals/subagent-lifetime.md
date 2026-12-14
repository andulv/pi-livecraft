# Subagent lifetime

Two changes to `pi-extensions/shub-agents/`, from the 2026-12 audit of 1,634 child sessions:

1. Everything a one-shot run starts dies with it.
2. The browser agent can be kept for several messages from the main agent, under bounds.

## Status

Part 1 is implemented and verified end to end (a real `subagent_browser` call leaves no
browser, profile directory, or socket behind). Part 2 waits on the decisions at the end.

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

## Part 2 — a browser the main agent keeps

The kept resource must never be inside the kill scope, so it is owned by the parent, not by the
child:

- On the first kept call the runner opens the browser **before** spawning the child, from the
  parent Pi process and outside the child's namespace:
  `playwright-cli -s=<name> open --browser=chrome --idle-timeout=<ms>`. It is then a member of
  the parent session's scope, so the process panel lists it and **End processes** reaches it.
- Every run, first or follow-up, is still a one-shot namespaced child that attaches to that
  browser by name and never runs `open`. Whatever else it starts dies with it.
- A follow-up resumes the child's persisted session (`pi --session-id <id>`; verified to recall
  earlier turns), so context carries over without a resident agent process. The runner
  generates the child session id up front so the browser name is known before the first run.
- Bounds: a per-session turn cap (proposed 8), after which the runner refuses and says to start
  a new one; the browser's own idle timeout (proposed 15 minutes); a follow-up whose browser is
  gone reopens a fresh one against the same conversation.

Tool surface, on `subagent_browser`:

| Call | Behaviour |
| --- | --- |
| `{ url, task, keep_open: true }` | New child session; the runner pre-opens the browser; the result names the session |
| `{ session, task }` | Resumes that session on its browser; `url` optional |
| `{ session, task, keep_open: false }` | As above, then the runner closes the browser |
| `{ url, task }` | Today's one-shot behaviour under part 1: the child's browser dies with it |

No per-agent "what to keep" hook is needed: the kept resource is the parent's and never enters
the namespace. Follow-up prompts must tell the child to re-snapshot, since element refs from
an earlier run are stale.

## Decisions for part 2

1. `keep_open` with an explicit default of `false` on every call, or `true` implied on
   follow-ups?
2. Limits: 15 minutes idle and 8 turns per kept session?
3. Is resuming the persisted child session enough, or should the kept browser also carry its
   login state across a closed browser (a `--persistent` profile)?

## Acceptance criteria

- Part 1: with namespaces available, a run's `setsid` daemon and background jobs are gone when
  `runShubChild` settles; timeout and abort still end Pi within the grace period; without
  namespaces, behaviour is today's plus the group SIGKILL on exit.
- Part 2: a kept browser survives its run and a follow-up attaches to it with the earlier
  turns in context; the cap and the idle timeout are enforced; the panel lists the browser
  under the parent session.
