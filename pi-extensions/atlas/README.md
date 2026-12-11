# Atlas for Pi

A port of [Atlas](https://github.com/papapitufo/atlas) (MIT, see [`LICENSE`](LICENSE)): see a codebase as nested
boxes you open in place, and see what changed per commit and per agent turn. This first version stays as close
to upstream as possible so it can be evaluated before anything is changed.

## Upstream pin

`papapitufo/atlas` commit `aec0ef1` (v0.3.0, 2026-12-10).

| Upstream | Here | Status |
|---|---|---|
| `skills/atlas/build.mjs`, `viewer.html`, `turn-hook.mjs`, `examples/shelf.json` | `skills/atlas/` | Unchanged |
| `demo/make-shelf.mjs` | `demo/` | Unchanged (`capture.mjs`, the README screenshot script, is left out) |
| `skills/atlas/SKILL.md` | `skills/atlas/SKILL.md` | Unchanged except step 5 (publish with `atlas_publish`), the hook's location, and the *Asking Claude* paragraph |
| `/atlas` (plugin skill command) | `/atlas` command → `/skill:atlas` | Same instructions; runs in the current session with its model and Pi's tools (`read`, `bash`, `edit`, `write`; no separate Grep/Glob) |
| `hooks/hooks.json` `UserPromptSubmit` / `Stop` | `before_agent_start` (user prompts) / `agent_settled` | Same `turn-hook.mjs`, same stdin fields (`cwd`, `session_id`, `prompt`), 15 s timeout |
| Claude artifact publishing | `atlas_publish` tool | Serves `atlas.html`, `diffs.json`, `source.json` from `<repo>/.atlas/` on `127.0.0.1` under a random path token |
| Artifact `window.claude.use("sample")` | Script added to the served page + `POST <token>/sample` | Same prompts and context (built by the unchanged viewer); each question runs in a fresh `pi --mode json` process with no tools, extensions, skills, context files, or system prompt; follow-ups replay earlier turns through a temporary session file |

## Behavior

- **Ask model:** `anthropic/claude-sonnet-5-5`, thinking off; override with `PI_ATLAS_ASK_MODEL` (`provider/model`).
  Upstream asks the artifact's "default" tier.
- **Page lifetime:** the server belongs to the Pi process that published it, so the link stops working when that
  process ends; call `atlas_publish` again for a new one. Opening `atlas.html` straight from disk works as
  upstream describes (no diffs, Ask only through "Copy for Claude Code").
- **Recording:** only repositories with `<git top>/.atlas/model.json` are recorded; snapshots go to
  `refs/atlas/turns/` and `.git/atlas/turns.jsonl`, never pushed (see upstream README for clearing them).
- **Security:** the page exposes the repository source in `source.json` and `/sample` spends model tokens, so
  both are reachable only through the unguessable token, on `127.0.0.1`. `model.json` and `index.json` are not served.

## Try it

```bash
node pi-extensions/atlas/demo/make-shelf.mjs /tmp/shelf
node pi-extensions/atlas/skills/atlas/build.mjs /tmp/shelf/.atlas/model.json --summary
```

Then ask Pi in `/tmp/shelf` to publish the atlas, or run `/atlas` in any repository.

Focused coverage: `test/atlas-server.test.ts`.
