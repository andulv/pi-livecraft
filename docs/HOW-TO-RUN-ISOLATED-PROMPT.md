# How to run an isolated prompt

`runPrompt()` executes a prompt in a disposable Pi process without touching
the active session. The process starts, runs the prompt, extracts the
assistant's response, and terminates — no messages, tool calls, or state leak
into the current conversation.

> Each isolated prompt runs with its own dedicated Pi profile under the user's
> home directory (`.pi/livecraft-isolated`; for example,
> `C:\Users\Ada\.pi\livecraft-isolated` on Windows). Pi may persist its model and
> thinking defaults there, but those writes never reach your main Pi configuration.
> The defaults you see in new sessions stay exactly as you left them.
> `auth.json` and `models.json` are links to your main profile instead of copies:
> OAuth refresh tokens rotate with every refresh, so a copied profile would hold a
> token the provider already rejected. Where the platform refuses symlinks, the
> credentials are re-copied from the main profile before each run and any token the
> isolated process rotated is copied back afterwards.

Use it when you need a quick Pi query from a widget, command, or UI element
without side effects on the session.

## The flow

```
src/api.ts: runPrompt(sessionId, options)
    │  POST /api/sessions/:id/run-prompt
    ▼
server/backend.ts   (validates prompt, forwards options)
    │  manager.request({ action: 'run_prompt', ... })
    ▼
server/manager.ts   (resolves cwd from session, delegates)
    │
    ▼
server/run-isolated-prompt.ts
    │  PiProcess(isolated: true, PI_CODING_AGENT_DIR=<home>/.pi/livecraft-isolated, ...)
    │  → poll get_available_models until the wanted model is listed (≤ 20 s), then set_model
    │  → prompt
    │  → wait agent_settled
    │  → get_messages → extract assistant text
    │  → terminate
    ▼
Assistant text (string)
```

## Signature

```ts
import { runPrompt, type RunPromptOptions } from './api.ts'

const text: string = await runPrompt(sessionId, options)
```

### `RunPromptOptions`

| Field | Type | Default | Description |
|---|---|---|---|
| `prompt` | `string` | **required** | The prompt sent to the model |
| `systemPrompt` | `string` | `undefined` | System prompt for the disposable session |
| `thinkingLevel` | `string` | `'off'` | `'off'`, `'low'`, `'medium'`, or `'high'` |
| `model` | `{ provider, modelId }` | profile default, else cheapest | Exact model to use; see [Model selection](#model-selection) |
| `modelProvider` | `string` | — | Select the cheapest listed model whose provider equals the value or begins with it plus `-` |
| `extensions` | `string[]` | `undefined` | Extension paths to load; omit to disable all |
| `tools` | `string[]` | `undefined` | Tool names to load; omit to disable all |
| `includeContextFiles` | `boolean` | `true` | Whether Pi loads `AGENTS.md`/`CLAUDE.md` from parent directories. Set `false` to disable automatic context and provide your own via `systemPrompt`. |

### Model selection

When `model` and `modelProvider` are omitted, the disposable process uses the default model recorded in its own profile
(`settings.json` → `defaultProvider`/`defaultModel`), and falls back to the cheapest listed model
only when that default is unavailable. `modelProvider` is useful for internal maintenance work
such as quota-period activation, where the cheapest model on a specific subscription plan is
required. An explicit provider request never falls back to another provider. A cheapest pick may
still be a model the account cannot use (for example a plan-gated free tier); the runner then
tries the next cheapest model in the same family, up to three models, and reports the provider
error if none replies. Point the isolated profile's default at a cheap local model to keep
ordinary auxiliary work off the model you are conversing with.

Pi registers extension-provided providers, such as the llama.cpp provider that publishes a running
router's models, only some seconds after the process starts. The runner therefore polls
`get_available_models` for up to 20 seconds until the wanted model is listed instead of racing
discovery; a requested `model` that never appears fails with the providers Pi did list.

## Examples

### Simple classification

```ts
const sentiment = await runPrompt(sessionId, {
  prompt: 'Classify: "This update broke production." → positive, negative, neutral. Output one word.',
  thinkingLevel: 'off',
})
// → "negative"
```

### With a custom system prompt and model

```ts
const summary = await runPrompt(sessionId, {
  prompt: 'Summarize the following diff in one sentence:\n' + diffText,
  systemPrompt: 'You are a code reviewer. Be precise and concise.',
  model: { provider: 'anthropic', modelId: 'claude-sonnet-4-20250514' },
  thinkingLevel: 'low',
})
```

### With tools enabled

```ts
const result = await runPrompt(sessionId, {
  prompt: 'Read package.json and tell me the project name.',
  tools: ['read'],
})
```

### With custom context files disabled

```ts
const result = await runPrompt(sessionId, {
  prompt: 'Analyze this code.',
  systemPrompt: `${mySystemPrompt}\n\n<project_map>\nsrc/\n  main.ts\n</project_map>`,
  includeContextFiles: false,
})
```

> **Note:** `--system-prompt` alone does not stop Pi from loading
> `AGENTS.md`/`CLAUDE.md`. The context files are appended *after* the
> system prompt. To provide your own context (e.g. a project map) without
> automatic injection, set `includeContextFiles: false`.

## When to use

- Quick classification, extraction, or transformation from a widget or command
- One-shot queries that shouldn't appear in the session history
- Short tasks that don't need the full agent loop (tools, follow-ups)
- Testing prompts without cluttering the conversation

## When NOT to use

- Multi-turn conversations → use the active session with `sendPiCommand`
- Tasks needing user interaction (confirmations, file picks) → the isolated
  process has no UI bridge
- Long-running work → the process is terminated after the first response
- Streaming output → only the final text is returned

## Related

- [Talk to Pi](/docs/HOW-TO-TALK-TO-PI.md) — send arbitrary RPC commands to the
  active session
- [Add a widget](/docs/HOW-TO-WIDGET.md) — use `runPrompt` from a sidebar widget
- [Add a palette command](/docs/HOW-TO-PALETTE-COMMAND.md) — use `runPrompt` from a
  command handler
