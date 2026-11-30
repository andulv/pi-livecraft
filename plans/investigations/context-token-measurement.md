# Context token measurement

Point-in-time research (2026-11-30) behind the compaction dialog's context breakdown. Implementation: `src/features/conversation/context-composition.ts`.

## Available data

- Every successful response stores provider-reported usage: `input`, `cacheRead`, `cacheWrite`, `output` (output includes reasoning). The snapshot delivers it with each assistant message.
- No provider reports tokens per source (system prompt, tools, tool results, reasoning). Pi has no tokenizer; its own estimates are chars/4.
- Pi's context size is `totalTokens` of the last usable response plus chars/4 for later messages; it ignores usage from before the latest compaction or context edit.

## Evidence

Consecutive successful responses on the same model, last 60 sessions. `D` = input growth, `R` = characters added in between; the ratio `(D − previous output) · 4 / R` is about 1 when chars/4 is accurate and the previous response is resent at its output size.

| Provider / model | Pairs | Ratio |
|---|---|---|
| zai glm-5.4 | 700 | 0.99 |
| github-copilot mai-code-2 | 2,552 | 0.99 |
| openai-codex gpt-6.x | 450 | 0.96–1.06 |
| qwen / deepseek | 260 | 1.00–1.08 |
| llama.cpp qwen3.8-flash | 482 | 1.39 |
| anthropic claude-opus-5-5 | 397 | 1.58 |

Input growth was negative in at most 1% of pairs. Claude tokenizes about 2.3 characters per token, so chars/4 undercounted Claude sessions by 40–50%. On sampled Claude, GLM, GPT, and llama.cpp sessions whose context ended with a response, the reconstructed total matched that response's usage to within one token; later messages add the same chars/4 estimate Pi adds.

## Known limits

- Inside a measured span the split is by characters; system prompt, tool definitions, summary, and kept messages share the first response's input.
- Hidden reasoning (OpenAI encrypted reasoning) has few visible characters, so its tokens are charged to responses and tool calls of the same response.
- Providers that drop earlier reasoning (likely Anthropic across turns) are detected only when growth is smaller than the previous output.
- Context edits and hidden extension messages are invisible to Livecraft; their tokens land in the span's visible categories.
