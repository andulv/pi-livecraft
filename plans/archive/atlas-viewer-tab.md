# Atlas as a Livecraft viewer tab

Status: implemented 2026-12-11 (commits `ec087260`, `7be997a3`, `1e5172e7`, and the extension cleanup that follows). Builds on the Atlas port in `pi-extensions/atlas/` (upstream `papapitufo/atlas` `aec0ef1`).

## Goal

Show a workspace's Atlas map as a tab in Livecraft's viewer pane, served by Livecraft's own backend, and let a
workspace without an atlas initialize one from that tab. The extension's private web server goes away. Atlas stays a
Livecraft-only capability: the extension remains in Livecraft's always-loaded list, so plain `pi` never sees it.

Atlas code stays in one folder per layer, behind a small number of registration seams, so it can later be switched
off or extracted without untangling other features.

## Decisions

| Question | Decision |
|---|---|
| Who serves the page | Livecraft's backend reads `<workspace>/.atlas/` files; the frontend renders them in a sandboxed viewer tab |
| Where Initialize runs | A new Livecraft session in the workspace, with the chosen model, running `/atlas`; visible and steerable |
| Initialize model | Suggested `anthropic/claude-opus-5-5`, editable `provider/model` field with the session's available models as suggestions |
| Ask model | `anthropic/claude-sonnet-5-5`, thinking off, no tools or context files (as in the first port) |
| Loading | Extension stays in `server/pi-extension-paths.ts`; no Pi package install |
| ELK layout library and fonts | Still loaded from upstream's CDN, allowed only inside the Atlas tab's own policy; hosting `elkjs` locally is a later choice that needs a dependency |

## Module layout and seams

| Layer | Atlas-owned module | Registration seam |
|---|---|---|
| Pi | `pi-extensions/atlas/` — skill, builder, viewer, turn hook, `/atlas`, `atlas_publish` | `server/pi-extension-paths.ts` |
| Shared | `shared/atlas.ts` — status type and file allow-list (the frame bridge protocol stays in `src/features/atlas/`, since only the frontend speaks it) | imported by the two modules below |
| Backend | `server/features/atlas/` — status and file reads | one route block in `server/backend.ts` |
| Frontend | `src/features/atlas/` — tab content, sandboxed document, bridge, init form | `PaneView` kind and `atlasOpen` in `workspace-viewer-state.ts`, one tab in `FileContentPane.tsx`, one palette command, props in `App.tsx`; API calls in `src/api.ts` |

Disabling Atlas means removing those seams; extracting it means moving the four modules. A runtime on/off setting
is not part of this change.

## Backend: `server/features/atlas/`

- `GET /api/atlas/status?cwd=` → `{ model: boolean, page: { mtimeMs } | null }`: two `stat` calls in `<cwd>/.atlas/`.
- `GET /api/atlas/file?cwd=&name=` → the text of `atlas.html`, `diffs.json`, or `source.json` only (allow-list,
  size cap), `cache-control: no-store`. `model.json` and `index.json` are not served.
- `cwd` is canonicalized with the existing `resolveWorkingDirectory`; both reads go through `measureOperation`.
- No process spawns; the build keeps running from the turn hook and the skill.

## Frontend: `src/features/atlas/`

**Tab.** A singleton Atlas tab per workspace, opened from the palette (`Open Atlas`). It asks for the status when
it becomes visible and every 5 s while it stays visible. A newer page shows "Map updated · Reload" rather than
reloading under the reader; a first page after initialization loads directly.

**Sandboxed document.** The tab fetches `atlas.html` through `src/api.ts` and renders it with
`<iframe sandbox="allow-scripts" srcdoc=…>`: an opaque origin that cannot read Livecraft's page, storage, or API.
The document gets a `Content-Security-Policy` meta tag (inline scripts, the ELK CDN, Google Fonts, `data:` images;
no `connect-src`) and a small runtime script placed before the viewer's scripts. The viewer file itself is unchanged.

**Bridge.** The runtime replaces what an opaque origin lacks and talks to the tab with versioned `postMessage`
requests; the tab accepts messages only from its own iframe window.

| Viewer needs | Runtime provides | Tab answers with |
|---|---|---|
| `localStorage` (box positions, theme) | in-memory storage seeded with a snapshot injected into the document | persists writes in Livecraft's `localStorage`, per workspace |
| `fetch("diffs.json")`, `fetch("source.json")` | a `fetch` wrapper for those two names | `GET /api/atlas/file` |
| `window.claude.use("sample")` | the same contract upstream's artifact runtime offers | `runPrompt()` with the selected session in this workspace; `not_granted` when there is none |
| Clipboard (`Copy for Claude Code`, git commands) | — | `allow="clipboard-write"` on the iframe |

Ask deviates from the first port in two ways: the answer arrives whole rather than streamed (the isolated-prompt
path returns final text), and follow-up questions are sent as one prompt that quotes the earlier turns, because an
isolated prompt takes a single message. Both are bounded to the bridge and can be lifted later by extending the
manager's isolated prompts.

**Initialize and update.** Without `.atlas/model.json` the tab shows an Initialize form: the model field and a
button. With a map loaded, the tab's header offers Reload and Update map, which opens the same form. Submitting
starts a new session in the workspace through the existing new-session flow, sends `set_model`, then the prompt
`/atlas`, and selects that session. The tab stays open and shows the map once the page exists.

## Extension

- `server.ts` and its HTTP server are removed; nothing in the extension listens on a port.
- `atlas_publish` checks that `.atlas/atlas.html` exists and returns where to see it (the Atlas tab).
- `SKILL.md` step 5 and the *Asking Claude* paragraph say the same; the other upstream files stay unchanged.
- A bare `/atlas` sends `/skill:atlas` with an explicit request, because Pi treats `/skill:` arguments as the
  request; without one, a model may only read the instructions (found while testing Initialize).

## Data flow

New catalog rows in `docs/DATA-FLOW.md`: Atlas status (2 `stat`, 5 s while the tab is visible, per tab) and Atlas
files (1 read per load or Ask context). Ask reuses the isolated-prompt row: one disposable Pi process per question.

## Commits

1. This plan.
2. Backend module, API functions, shared protocol, focused test, data-flow rows.
3. Atlas viewer tab: sandboxed document, bridge, palette command.
4. Initialize and update from the tab.
5. Extension: remove its web server, point `atlas_publish` and the skill at the tab, update docs.

## Validation

- Focused tests: backend allow-list and status; document builder and bridge message validation; viewer-state tab
  transitions.
- `npm run typecheck`, Oxlint on changed paths, format check.
- In the running app: open the tab here (map, commit timeline, diff, Ask, positions survive reload) and in a
  workspace without an atlas (form, new session starts with the chosen model).
