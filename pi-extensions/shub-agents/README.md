# Shub agents

`index.ts` registers one `subagent_<name>` Pi tool for each bundled definition in
`agents/index.ts`. A definition owns its caller arguments, prompt, tools, model
list, effort levels, and default report size. The extension shares child-process
isolation, tool-budget enforcement, progress, persistence, and result shaping.

Each call starts one `pi --mode json --print` child in the parent's workspace.
Global and project extensions, skills, prompt templates, themes, and context
files are disabled. The child receives only its definition's tools plus the
internal budget, ownership-marker, and browser-session identity extensions. The browser identity is unique to the child rather than inherited from its parent. Definitions may declare extra
extension entries and toolchain flags via `extensions`, `providerArgs`, and
`providerEnv`. Declaring `bash` grants full Bash access; there is no sandbox yet.

The caller may select a declared effort level, `max_chars` from 1 to 100,000,
and `files`: paths of text files whose contents Pi embeds into the child's
initial message at spawn (the child never gets file tools). Effort controls the
hard process timeout and soft/hard tool-call counts; `max_chars` independently
controls the report returned to the parent. The child is told the effort and
report values. Progress updates stay in tool UI state rather than parent
conversation context.

Each definition declares an ordered `models` list. `modelSelection` sets how the
list is used: `fallback` (default) starts every call at the first model and
retries the next one only when a run fails with a provider error (auth,
credits, network, unknown model) without a report; `random` picks one model per
call and never retries.

Runs persist as ordinary Pi session files with a `livecraft.shub-agent` ownership
entry. The server uses that marker to hide child sessions by default and group
them under their owner when requested. The tool result includes the child
session path when it can be resolved.

## Process lifetime

Everything a run starts ends with it. On Linux with unprivileged user namespaces
the child runs in its own PID namespace (`unshare --user --map-user=… --pid
--fork --mount-proc -- pi …`, probed once per parent process; `PI_SHUB_PID_NAMESPACE=0`
disables it), so a Playwright daemon that leaves the process group or a background
job a tool started is killed by the kernel when the child exits, on every exit path.
Timeout and abort still signal the process group, SIGTERM then SIGKILL, which ends
Pi inside the namespace as before. Without a namespace the runner additionally
sends SIGKILL to the group once the child has closed, which ends background jobs
but not a daemon that left the group. A child with a shell also closes its browser
session on exit (`browser-cleanup.ts`), so Chrome removes its temporary profile and the
CLI its socket; only the SIGKILL force path can leave those behind, and `playwright-cli list`
ignores a stale socket. An agent that must leave something for the caller hands it over
by file path, not by leaving a process running — unless the run is kept.

## Kept sessions

An agent that declares `keepable` (only `subagent_browser` today) gets two shared
parameters. `keep_open: true` keeps everything the run started — its browser and anything
else — running after it ends: the run gets no PID namespace, no group kill on exit, and its
browser is not closed. The result names the child session. A later call with `session: <id>`
resumes that child session (`pi --session-id`), so its earlier turns are in context and it
finds its processes still running; the agent's `keepable` text is put in front of the task
(for the browser: the browser is already open, use `goto`, never `open`, and re-snapshot).

Nothing is implied on a follow-up: `keep_open` defaults to `false` on every call, so a
follow-up that does not ask again ends the session after it runs. A kept session also ends
after 15 minutes without a call. Ending one closes its browser by name and then asks the
backend to end every process carrying the child session's marker (`POST
/api/agent-processes/kill` with `{ sessionId }`, the route behind the panel's **End
processes**). Each result reports the turn count and cumulative tokens; there is no turn cap.

The bookkeeping (turns, the idle timer) lives in the parent Pi process. If that process
exits or is reloaded first, the kept processes stay until a follow-up with `keep_open:
false`, the process panel, or the Playwright daemon's own one-hour idle timeout ends them,
and a follow-up from a new parent process counts turns from one again. A non-browser process
that clears its environment is not found by the marker; the plan's follow-up is a systemd
scope per kept session.

## Browser verification

Use `subagent_browser` with an absolute `url` and a `task` that names the workflow,
checks, permitted state changes, and desired evidence. It uses a fresh named
Playwright browser, not the parent's open or authenticated tabs. Use the parent
browser for a single quick check or when the existing browser state matters.

The parent receives a text report (2,400 characters by default), usage metadata,
and a child session link when available, not the tool trace or screenshots.
On failure, diagnostics omit raw tool evidence; the child session remains available
for inspection. To inspect an individual screenshot, ask the worker to save it
and return its path. The worker has `bash` and `read`; browser-only scope is an
instruction, not a sandbox. Delegate only authorized sites and actions. The
browser the worker opens is a member of the worker's PID namespace and closes
with the run; the Browser pane can watch it while it runs.

The opt-in model comparison runs a local workflow with a known viewport regression
and a screenshot-only check. It calls configured model providers. It prints JSONL
with elapsed time, tool work, report checks, token usage (including cache), and the
location of the child sessions and artifacts:

```bash
pi --no-extensions --no-mcp --no-tools --no-session --print \
  -e pi-extensions/shub-agents/evals/browser.ts --browser-eval-reps 2 </dev/null
```

For public-site checks, the separate opt-in benchmark runs the current worker
against AmberSolutions and Hydrafit with real Chrome navigation and screenshots.
It calls external model providers and visits those sites. Run the model matrix or
replace `models` with `prompts` to vary one prompt at a time:

```bash
pi --no-extensions --no-mcp --no-tools --no-session --print \
  -e pi-extensions/shub-agents/evals/browser-live.ts --browser-live-suite models </dev/null
```

Use `--browser-live-match haiku,amber` to select specific trials. Site content
can change; re-verify expected facts before interpreting reruns. See the
[pilot](/plans/investigations/browser-subagent-benchmark.md) and
[live-site results](/plans/investigations/browser-subagent-live-benchmark.md).

## Add an agent

Add an agent by creating one TypeScript module with `defineSubagent(...)` and
adding it to `agents/index.ts`. Keep parent-visible descriptions, parameter
help, snippets, and guidelines concise. The v2 design history is in
[`plans/proposals/subagents-v2.md`](../../plans/proposals/subagents-v2.md).

Focused checks:

```bash
npm test -- test/shub-agent-runner.test.ts test/shub-agent-session.test.ts test/subagent-definition.test.ts test/sidebar-sessions.test.ts
npm run typecheck
npm run lint
```
