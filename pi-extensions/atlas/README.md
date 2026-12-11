# Atlas for Pi

A port of [Atlas](https://github.com/papapitufo/atlas) (MIT, see [`LICENSE`](LICENSE)): see a codebase as nested
boxes you open in place, and see what changed per commit and per agent turn. It stays close to upstream so it can
be evaluated before anything is changed. It is part of Livecraft: Livecraft loads it into every session it starts,
serves the map in the viewer pane's Atlas tab, and plain `pi` never loads it.

## Upstream pin

`papapitufo/atlas` commit `aec0ef1` (v0.3.0, 2026-12-10).

| Upstream | Here | Status |
|---|---|---|
| `skills/atlas/build.mjs`, `viewer.html`, `turn-hook.mjs`, `examples/shelf.json` | `skills/atlas/` | Unchanged |
| `demo/make-shelf.mjs` | `demo/` | Unchanged (`capture.mjs`, the README screenshot script, is left out) |
| `skills/atlas/SKILL.md` | `skills/atlas/SKILL.md` | Unchanged except step 5 and its reply line (publish with `atlas_publish`, see the Atlas tab), the hook's location, and the *Asking Claude* paragraph |
| `/atlas` (plugin skill command) | `/atlas` command → `/skill:atlas <request>` | Same instructions; a bare `/atlas` adds the request "Map the repository in the current directory, or refresh its atlas." because Pi treats `/skill:` arguments as the request. Runs in the current session with its model and Pi's tools (`read`, `bash`, `edit`, `write`; no separate Grep/Glob) |
| `hooks/hooks.json` `UserPromptSubmit` / `Stop` | `before_agent_start` (user prompts) / `agent_settled` | Same `turn-hook.mjs`, same stdin fields (`cwd`, `session_id`, `prompt`), 15 s timeout |
| Claude artifact publishing | `atlas_publish` tool + Livecraft's Atlas tab | The tool checks the build and points at the tab; Livecraft's backend reads `atlas.html`, `diffs.json`, `source.json` ([`server/features/atlas/`](/server/features/atlas/atlas.ts)) |
| Artifact `window.claude.use("sample")` | The Atlas tab's frame bridge ([`src/features/atlas/`](/src/features/atlas/README.md)) | Same prompts and context (built by the unchanged viewer); each question is an isolated Livecraft prompt with no tools or context files. Answers arrive whole; follow-ups quote earlier turns in one prompt |

## Behavior

- **Ask model:** `anthropic/claude-sonnet-5-5`, thinking off (`src/features/atlas/atlas-document.ts`). Upstream
  asks the artifact's "default" tier.
- **Mapping from the tab:** without an atlas, the tab offers Initialize; with one, Update map. Both start a new
  session in the workspace with the chosen model (suggested `anthropic/claude-opus-5-5`) and send `/atlas`.
- **Recording:** only repositories with `<git top>/.atlas/model.json` are recorded; snapshots go to
  `refs/atlas/turns/` and `.git/atlas/turns.jsonl`, never pushed (see upstream README for clearing them). After a
  turn that changed files or moved HEAD the hook rebuilds the page, and an open tab offers Reload.
- **Outside Livecraft:** opening `.atlas/atlas.html` straight from disk works as upstream describes (no diffs, Ask
  only through "Copy for Claude Code").

## Try it

```bash
node pi-extensions/atlas/demo/make-shelf.mjs /tmp/shelf
node pi-extensions/atlas/skills/atlas/build.mjs /tmp/shelf/.atlas/model.json --summary
```

Then open `/tmp/shelf` in Livecraft and its Atlas tab, or run `/atlas` (or the tab's Initialize) in any repository.
