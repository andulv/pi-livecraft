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
instruction, not a sandbox. Delegate only authorized sites and actions.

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
