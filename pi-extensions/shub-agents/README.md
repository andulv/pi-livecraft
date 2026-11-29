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
