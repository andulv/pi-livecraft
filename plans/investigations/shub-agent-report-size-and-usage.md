# Shub-agent usage and report-size investigation

## Status

Investigation notes, not an implementation contract. This records observed usage,
options considered, and the current design direction for subagent response size.

## Scope

Pi session logs were inspected across 28 workspace directories for 2026-09-12
through 2026-11-30. The sample contained:

- 1,079 `subagent_consultant`, `subagent_repo_explore`, and
  `subagent_web_research` calls
- 274 parent sessions
- 1,019 successful runs with usage details
- 54 errored calls and 6 calls without a recorded result
- 256 million total child tokens, versus about 7.1 million returned report
  characters
- 349 calls issued in 139 parallel parent batches

The sample is real usage, but not evenly distributed: CatHerder workspaces
accounted for most calls, followed by Pi Livecraft, one writing project, and a
smaller collection of other projects.

## What the logs showed

### Subagents are used heavily

`repo_explore` was the dominant agent (812 calls), followed by `web_research`
(240), then `consultant` (27).

Calls frequently delegated broad investigation while keeping the parent context
focused. Parallel batches of independent subagent questions were common.

The aggregate successful-run telemetry was:

| Metric | Repo explore | Web research | Consultant | Total |
|---|---:|---:|---:|---:|
| Successful runs with details | 774 | 220 | 25 | 1,019 |
| Child tokens | 183.0m | 73.2m | 0.38m | 256.6m |
| Sum of run durations | 47,773 s | 14,169 s | 1,566 s | 63,508 s |
| Tool calls | 19,163 | 2,197 | 0 | 21,360 |
| Returned report characters | 5.62m | 1.32m | 0.15m | 7.09m |
| Recorded model cost | $9.58 | $2.88 | $2.63 | $15.09 |

Usage was concentrated but covered varied projects. The CatHerder main workspace
and its worktrees produced 765 calls (71%); Pi Livecraft produced 178 (16.5%);
the Scifi writing project produced 67 (6.2%); and all remaining workspaces
produced 69 (6.4%). Some parent sessions delegated repeatedly: 79 had one call,
55 had two, and the busiest session contained 38 calls.

Caller inputs also showed a clear routing pattern:

- 1,072 of 1,079 calls (99.4%) explicitly selected `effort`; only 7 used the
  default.
- 1,002 of 1,079 calls (92.9%) explicitly selected `max_chars`.
- 525 of 812 `repo_explore` tasks were numbered or list-structured, and 538
  referenced source paths, filenames, or code/documentation extensions.
- 121 of 240 `web_research` tasks contained multiple questions, while 117 used
  numbered or list-structured scopes.
- `consultant` received files in 22 of 27 calls, totaling 59 embedded text files.
  Neither the repository nor web agent received `files` in this sample.

### Failures and incomplete runs

The 54 errors were not one uniform problem:

| Agent | Errors | Main recorded causes |
|---|---:|---|
| Repo explore | 34 | 15 timeouts, 14 no-report exits, 5 cancellations |
| Web research | 18 | 6 timeouts, 11 no-report exits, 1 argument validation failure |
| Consultant | 2 | 1 unavailable-tool error, 1 cancellation |

Six additional calls had no later tool-result entry in the scanned log. Those may
represent interrupted sessions or incomplete persistence rather than an agent
response. Ownership-marker checks succeeded for every successful result that
reported a child path; no successful inspected run had a missing marker.

The observed error rate improved with investigation effort but at a large token
cost: `repo_explore` quick runs errored in 14.3% of calls, standard in 5.0%,
deep in 3.3%, and max in 2.4%. `web_research` quick errored in 13.0%, standard
in 6.4%, and deep in 5.5%.

The 25 completed-without-report failures are particularly relevant to wrapping
up. Several occurred on large or highly scoped tasks after substantial tool
work, suggesting that some child runs exhausted their investigation budget
before producing a final assistant answer.

### Report truncation was common

About 23% of successful reports were truncated:

- `repo_explore`: 19%
- `web_research`: 36%
- `consultant`: 20%

The current host behavior measures the completed child text and slices the
prefix to `max_chars`. This can remove the answer's ending, the remaining
numbered findings, uncertainty, recommendations, or a web report's entire
Sources section. Truncation also happens after the expensive child run, so it
does not save investigation cost.

### `max_chars` gives a false impression of precision

Callers explicitly supplied `max_chars` in 93% of calls, using more than 50
values. Examples included 6,250, 9,300, and 12,500. The variety suggests that
the field is actively used, but the arbitrary numeric precision does not appear
to correspond to a reliable model capability: the child cannot reliably count
JavaScript string characters while composing a report.

The child reports were often substantially shorter or longer than the caller's
chosen value. A numeric value is therefore closer to an aspiration than an
enforceable report contract. There was no stable “good” size boundary in the
sample:

- 131 successful `repo_explore` reports were truncated; 61 additional reports
  ended within 10% of their requested limit without being marked truncated.
- 80 successful `web_research` reports were truncated, including 42% of deep
  runs.
- `repo_explore` output clustered around 5k–10k characters even when the caller
  requested 10k–20k, indicating synthesis and truncation rather than exact
  size-following.
- The largest successful reports after host slicing were around 34k characters
  for repository work and 20k characters for web research, despite much larger
  selected values in some calls.

### Tool ceilings are the useful limits

`effort` controlled process deadline and investigation tool calls. These limits
matched observable resource use:

| Agent / effort | Median tokens | Median elapsed |
|---|---:|---:|
| Repo quick | 25k | 18.5 s |
| Repo standard | 67k | 35 s |
| Repo deep | 198k | 61 s |
| Repo max | 498k | 111 s |
| Web standard | 122k | 46 s |
| Web deep | 252k | 74 s |

Many runs reached the configured investigation ceilings. For successful
`repo_explore` runs, about 71% reached the soft target and 50% reached the hard
target. For successful `web_research` runs, about 53% reached the soft target
and 28% reached the hard target.

These bounds are meaningful because tool calls and process lifetime are
observable and enforceable. Report characters are less reliable and less
useful.

### `repo_explore` needed an explicit capability boundary

`repo_explore` has only `fffind`, `ffgrep`, and `read`. It cannot run Bash, Git,
builds, or tests, and it cannot inspect staged or untracked working-tree state.

The logs nevertheless contained requests to run Git commands, inspect the
working tree, or execute tests. Multiple successful reports explicitly had to
state that Bash or Git was unavailable.

Its parent-visible description and prompt snippet now state:

> Read-only indexed source inspection; cannot run Git, commands, builds, tests,
> or inspect staged/untracked state.

This capability clarification is separate from the report-size design.

## Options considered

### 1. Keep the current `max_chars` contract

The caller supplies an exact maximum. The child is told the final-report limit,
and the host slices completed output when it is longer.

**Pros**

- Simple implementation.
- Gives the parent direct control over how much text enters its context.
- Callers already use the argument frequently.

**Cons**

- Prefix slicing damages semantic completeness.
- It can remove citations, conclusions, or the answers to later questions.
- It happens after the expensive work and saves no investigation cost.
- The child cannot count JavaScript characters reliably while generating.
- Arbitrary values such as 6,250 add apparent precision without practical
  control.
- A tool result can look successful even though it contains an incomplete
  report.

### 2. Treat `max_chars` as a soft target and preserve the whole report

The host tells the child to aim near a requested size but does not slice it.

**Pros**

- Avoids destroying completed reports.
- Lets the child balance density against correctness.
- Retains some caller influence over report size.
- Small conceptual change for existing callers.

**Cons**

- The target remains an unreliable numeric estimate.
- Actual results can still be much larger than the parent's expectation.
- It retains unnecessary schema and result bookkeeping.
- Different agents may interpret character count very differently.

### 3. Detect an oversized final report and request one rewrite

After a completed report exceeds `max_chars`, inject a hidden continuation asking
the child to rewrite it under the requested value while preserving conclusions,
evidence, and citations.

**Pros**

- Produces a complete condensed report rather than a sliced prefix.
- Preserves the caller's apparent size control.

**Cons**

- Adds another model call, latency, and cost to the most expensive runs.
- The child still cannot reliably guarantee exact character counts.
- Rewrites can introduce omissions or factual drift.
- The instruction is awkward: it asks a model to optimize to an arbitrary count
  after it has already synthesized the answer.
- A second oversized report requires another policy decision.

This option was rejected as over-engineered.

### 4. At the report-length threshold, interrupt and ask the child to finish

Monitor response length while streaming and inject a message when the report is
near `max_chars`.

**Pros**

- Could prevent some output cost if implemented perfectly.
- Keeps the generated response naturally bounded.

**Cons**

- Streaming text is not a public, reliable point for asking the model to change
  course before the assistant turn is complete.
- Character position says little about semantic completeness: a long evidence
  section may still need a short conclusion and Sources section.
- It risks stopping before the report's most important synthesis.
- It adds lifecycle complexity to solve a weakly defined limit.

This option was not recommended.

### 5. At the soft tool budget, ask the child to wrap up

When investigation reaches its soft target, the tool guard or child prompt says:
stop collecting optional evidence and return one complete response from the
evidence already collected.

**Pros**

- Uses an observable event rather than unreliable output-character progress.
- Encourages completion before the hard investigation ceiling.
- Avoids making the child count report characters.
- Can reduce empty-report failures caused by spending the whole budget on
  discovery.

**Cons**

- The child may still run parallel sibling calls already in flight.
- The prompt must be clear that the response itself must be completed, not
  merely shortened.
- It cannot guarantee a specific returned size.

This is a reasonable improvement to investigation behavior and is independent
of `max_chars`.

### 6. Remove `max_chars` and use semantic report guidance

The caller asks for a terse answer, focused evidence, or a full investigation in
the task itself. A future enum such as `detail: "brief" | "focused" | "full"`
may be added if repeated prompting proves it useful.

**Pros**

- Matches how models naturally interpret writing instructions.
- Removes false numeric precision.
- Removes truncation and normal-success truncation metadata.
- Simplifies the definition, schema, prompt, runner, details, and tests.
- Keeps the child responsible for one complete standalone report.

**Cons**

- Loses a direct numeric context-budget control for the parent.
- Semantic detail levels are not exact either.
- Very large output still requires an exceptional host-level safeguard.

This is the preferred direction.

## Current design direction

Split ownership clearly:

- **Caller / parent agent**: choose the investigation scope, key questions,
  evidence requirements, and semantic desired detail.
- **Subagent**: choose how to structure and finish its complete report.
- **Shub host**: enforce process timeout and tool-call bounds, persist the child
  session, and protect itself from runaway or malformed output.

The preferred normal behavior is:

> Investigate within the effort and tool budgets, then return one complete
> response without report slicing or a second condensation turn.

At the soft tool target, the child may be reminded to stop optional evidence
collection and wrap up. At the hard target, further calls remain blocked and the
child must synthesize from what it has.

A generous internal operational ceiling can remain as a failure safeguard. It
should not be exposed as an ordinary `max_chars` feature and should not turn a
successful result into a silently incomplete prefix. If an exceptional ceiling
is exceeded, the tool should report the overflow and point to the persisted
child session rather than slice the report.

## Likely code impact if the preferred option is implemented

- `pi-extensions/shub-agents/index.ts`
  - remove the public `max_chars` parameter and caller/default resolution
  - remove normal-result slicing and truncation markers
  - remove normal-success truncation details
- `pi-extensions/shub-agents/define.ts`
  - remove `maxOutputChars` from agent definitions
  - remove the final-report character limit from composed prompts
- `pi-extensions/shub-agents/runner.ts`
  - stop applying a normal final-report cap
  - retain only an exceptional, clearly reported output-safety guard
- `pi-extensions/shub-agents/agents/*.ts`
  - remove per-agent `maxOutputChars`
  - emphasize concise, complete, standalone reporting in existing prompts
- `pi-extensions/shub-agents/budget-guard.ts`
  - optionally add a one-time soft-target wrap-up instruction
- focused tests and README documentation
  - assert complete successful output
  - assert semantic target/budget behavior rather than prefix truncation
  - document that report length is not caller-enforced

## Open measurement questions

If response-size behavior is changed, collect:

- actual output length by agent and effort
- soft- and hard-tool-budget reach rates
- empty-report and timeout rates
- oversized-output safeguard activations
- qualitative examples where semantic brevity is better or worse than numeric
  targeting

These measurements should determine whether a semantic `detail` argument is
needed. It should not be added solely to replace `max_chars` one-for-one.
