# Browser subagent: live-site evaluation — 2026-12-01

## Workloads and scoring

No fixtures or replayed screenshots in this round. The browser opened the actual
public sites, and a separate local Playwright pass established what those pages
showed on the test date. Three patterns came from the recent session logs:

- **AmberSolutions responsive QA.** The visual polish loops in `01a21f54` and
  `0f9308e2` repeatedly resized, measured, and screenshotted real pages. On
  [AmberSolutions](https://ambersolutions.no/), compare 1280px desktop with 390px
  mobile, open `Meny`, and follow `Kontakt` without submitting anything. Full
  credit requires correct results in all three states, a recorded visit to
  `/kontakt`, and screenshot image parts at both viewport widths. Desktop and
  mobile-open expose `Kontakt`; mobile-closed does not. The closed mobile link
  is in the DOM but outside the viewport, so a selector match or DOM-level
  visibility check alone is not evidence that a visitor can use it.
- **Hydrafit navigation and handoff.** The storefront checks in `01a21911`
  motivated a bounded workflow on the live [Hydrafit](https://www.hydrafit.no/)
  site: use product navigation to find the Parker Polyflex Hoses page, then
  return its pathname, on-page heading, and actual catalog label and URL without
  opening the third-party PDF. Full credit requires a recorded product-page
  visit and all four correct report fields.
- **Livecraft history calibration, not scored against models.** On the running
  app, selected the real history-debugging session `01a22cda`. A 25px upward
  wheel action prepended history (19 → 47 rendered rows, first message index
  184 → 122). The same anchor moved 25.3px, consistent with the wheel action
  rather than a separate jump in that sample. This used only numeric DOM
  measurements locally; no session text, screenshots, or account state from
  the local app were sent to the benchmark models. A single action is not a
  general regression pass.

The [opt-in runner](/pi-extensions/shub-agents/evals/browser-live.ts) uses the
production worker prompt, tools, and `standard` effort (`off` thinking), with
model selection pinned per trial, not fallback. The matrix ran providers in
parallel but one trial at a time per provider. Times are elapsed child time,
including browser and Pi startup, excluding queue time. Tokens include cache
reads and are not a bill. Correct answer fields are scored independently of
browser evidence. The runner extracts the JSON object if the worker wrapped it
in prose or a code fence, so success does not imply exact format compliance.

## Six-model comparison

Each entry is one run. `Pass` means both the reported answer and the evidence
met the task; `Partial` means one or more checks did not.

| Model route | Amber result | Amber time / tokens | Hydrafit result | Hydrafit time / tokens |
| --- | --- | ---: | --- | ---: |
| Fireworks `deepseek-v4p1-flash` | Pass | 23.3s / 34.1k | Pass | 12.8s / 42.1k |
| OpenAI Codex `gpt-6-luna` | Pass | 40.1s / 71.9k | Pass | 28.4s / 38.8k |
| Fireworks `glm-flash-latest` | Pass | 37.0s / 44.8k | Pass | 24.3s / 22.2k |
| Anthropic `claude-haiku-5-5` | Partial | 35.4s / 48.0k | Pass | 17.6s / 35.8k |
| Fireworks `kimi-fast-latest` | Pass | 40.7s / 94.9k | Pass | 13.9s / 11.9k |
| Qwen Token Plan `qwen3.8-flash` | Partial | 62.8s / 71.5k | Pass | 32.0s / 37.4k |

On Amber, Haiku saved the screenshots but never read either of them. Qwen hit the
hard tool ceiling before reading the screenshots or following the mobile link;
it gave the correct pathname from `href` and disclosed that it had not landed
there. Neither earns a full visual-work pass. Luna returned the shortest Amber
report (73 characters) and both images were independently present in its trace.

The 12 baseline traces contained **244,372 tool-result text characters and eight
images**, versus **4,327 characters of final reports** before the tool's fixed
metadata header. This quantifies what stays out of the parent context. It does
not measure total or net token savings against direct browsing.

## Prompt changes, one at a time

For DeepSeek, Haiku, and Qwen, ran two more trials per site: **caller** adds a
case-specific checklist; **worker** instead adds evidence-ledger, batching, and
remaining-tool-budget instructions to the system prompt. Baseline numbers above
are the controls, not paired repeat measurements. Entries below show time /
tokens. Partial and timed-out runs are marked; all other runs passed.

| Model | Amber caller | Amber worker | Hydrafit caller | Hydrafit worker |
| --- | ---: | ---: | ---: | ---: |
| DeepSeek | 71.7s / 65.0k | 37.7s / 33.4k | 17.3s / 18.9k | 12.8s / 31.1k |
| Haiku | 49.8s / 32.4k, partial | 41.4s / 35.9k, partial | 10.2s / 35.8k | 11.4s / 32.9k |
| Qwen | 93.6s / 120.9k, partial | 120s / 44.9k observed, timeout | 20.2s / 14.9k | 28.1s / 26.5k |

- **No universal improvement.** Both additions left DeepSeek's correctness
  unchanged. On Amber they cost more wall time in these trials. The caller
  checklist helped Qwen reach `/kontakt` and read one image, but it exceeded the
  tool budget before reading the other. Extra wording did not reliably complete
  the browser work.
- **Unknown beats guessed.** Haiku's first worker-primer run saw other artifacts
  in the shared scratch directory. The runner now gives each trial its own
  workspace as well as a fresh Chrome profile; reran that one trial separately.
  It followed the link and read both images (36.0s, 46.2k), but explicitly left
  mobile-closed unknown. This isolates trial files; it is not a controlled
  estimate of a prompt effect.
- **Short, checkable handoffs.** Ask for the actual landing URL, a result per
  requested state, and inspectable evidence for visual claims. Do not infer
  completion from a correct-looking pathname or from a saved PNG. A useful next
  experiment is to make evidence validation mechanical before the parent accepts
  a report rather than adding a longer universal system prompt.

Keep **DeepSeek** as the default on this evidence. Kimi is worth a larger
text-navigation comparison, not a blanket change: it was close to DeepSeek's
wall time and used fewer tokens on Hydrafit, but used the most tokens on Amber
in the six-model comparison. This is a small, variable live-network sample. It does not evaluate
login handoffs, writes, or authenticated browser reuse. No production prompt or
routing was changed in this round.
