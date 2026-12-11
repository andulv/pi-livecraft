# Atlas tab

The viewer pane's Atlas tab shows the workspace's Atlas map: the upstream viewer page that the Atlas Pi extension
(`pi-extensions/atlas/`) builds into `<workspace>/.atlas/`, read through `GET /api/atlas/status` and
`GET /api/atlas/file` (`server/features/atlas/`, contract in `shared/atlas.ts`).

- `AtlasPane.tsx` checks the status when the tab becomes visible and every 5 s while it stays visible, loads the
  first built page by itself, and offers Reload when a newer build appears rather than reloading under the reader.
  The pane stays mounted while its tab is open, so the map keeps its open boxes behind other tabs.
- `atlas-document.ts` builds the frame document: a policy (inline scripts, the ELK CDN, Google Fonts; no
  `connect-src`) and a runtime placed before the unchanged viewer, rendered with `srcdoc` in an `allow-scripts`
  sandbox, so the map has an opaque origin and cannot reach Livecraft's page, storage, or API. The runtime bridges
  `localStorage`, `fetch("diffs.json" | "source.json")`, and `window.claude.use("sample")` to the tab with
  versioned `postMessage` requests; the tab accepts them only from its own frame.
- Ask runs each question as an isolated prompt (`runPrompt`) with `anthropic/claude-sonnet-5-5`, no tools or
  context files, borrowing a live session's id. Answers arrive whole; a follow-up quotes the earlier turns.
- `atlas-storage.ts` keeps the viewer's storage (box positions, theme) per workspace in Livecraft's own storage.
- `AtlasMappingForm.tsx` starts a mapping run: without an atlas it fills the pane (Initialize); with a map, the
  header's Update map opens it as a strip. `App.tsx` starts a new session in the workspace, sends `set_model` with
  the chosen `provider/model` (suggested `anthropic/claude-opus-5-5`, parsed by `atlas-mapping.ts`), then `/atlas`.
  The tab keeps checking the status and loads the first built page by itself.

Registration seams: `PaneView` `atlas` and `atlasOpen` in `workspace/workspace-viewer-state.ts`, the `atlasTab`
slot of `files/FileContentPane.tsx` filled in `App.tsx`, and the `open-atlas` palette command.

Focused coverage: `test/atlas-document.test.ts`, `test/workspace-viewer-state.test.ts`, `test/atlas.test.ts`.
