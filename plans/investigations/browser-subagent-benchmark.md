# Browser subagent pilot — 2026-12-01

## Setup

The [opt-in benchmark](/pi-extensions/shub-agents/evals/browser.ts) used the
Shub child runner and browser agent prompt, with `standard` effort and `off`
thinking. Three model routes each ran two variants of each task, serially, with
fresh Pi and Chrome sessions. The fixture was local and synthetic:

- **Workflow:** at 390px and 1440px, open the sidebar, save filters, read the
  confirmation, and check whether the composer is inside the viewport without
  scrolling. The fixture recorded the save at both widths independently of the
  report. Which width failed changed between variants.
- **Visual:** save and read a screenshot; identify the colors of two canvas
  blocks and return the evidence path. The left color changed between variants.
  Child sessions confirm an image tool result on all six visual runs.

## Results

Times are child wall time including startup and browser work. Usage is the Pi
assistant token total including cache reads, not a billing measure. Report size
excludes the fixed tool metadata header. Medians are per run; each task has two
samples per model.

| Model route | Workflow correct | Visual correct | Workflow time | Visual time | Tokens / run | Report chars / run |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Fireworks `deepseek-v4p1-flash` | 2/2 | 2/2 | 20.8s | 6.6s | 20,110 | 579 |
| OpenAI Codex `gpt-6-luna` | 2/2 | 2/2 | 33.8s | 14.0s | 22,575 | 143 |
| Fireworks `glm-flash-latest` router | 1/2 | 2/2 | 36.7s | 7.2s | 11,259 | 583 |

All six workflow runs recorded both saves. GLM's failed report contained the
right coordinates (the desktop composer occupied y=838–880 in a 900px viewport)
but twice said it was below the viewport. This was a synthesis error, not an
interaction error. The first exact-format grader also rejected one correct
DeepSeek report because it wrote `390x750` and `1440x900` instead of bare widths;
the table uses reviewed verdicts. The grader now accepts both forms.

DeepSeek was the quickest on the workflow and got the results right, but was
more verbose and included some nonessential observations. Luna was slower but
returned the cleanest handoff, with all four reports under 223 characters.
GLM used the fewest tokens, but its unqualified wrong verdict would have sent the
parent looking for a nonexistent desktop bug. Use **DeepSeek → Luna → GLM** as
provider-error fallback order. Fallback does not catch an incorrect report.

After the comparison, the prompt was tightened to honor the caller's format
and check verdicts against measurements. A separate smoke run through the
registered tool checked an exact tab title using the final prompt and default
model, and returned a single text part with a persisted child ownership marker.
In the pilot the reports were 88–1,186 characters; no snapshot, browser log, or
image needed to be forwarded. This proves the trace stays out of the parent
result, not that delegation is cheaper overall. There was no matched main-agent
baseline, and the tasks did not evaluate design judgment, authenticated
workflows, or long debugging loops.
