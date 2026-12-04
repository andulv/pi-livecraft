# Pi skills

Skills Livecraft injects into every persistent Pi session it spawns.

- `livecraft-browser/` teaches agent-owned named Playwright CLI browsers, multiple
  tabs, optional extra browser names, and targeted cleanup. Livecraft discovers
  and displays these browsers; agents no longer attach to a shared predicted CDP URL.
- `livecraft-openui/` teaches optional inline UI in assistant replies. Its bounded component catalog is also used by the frontend validator.
- `reladraw/` teaches diagram authoring and validation with the `reladraw` CLI;
  the viewer pane renders `.reladraw` files on demand.

`server/pi-process.ts` owns the skill paths (passed via `--skill`).
`pi-extensions/browser-session.ts` owns browser identity at logical session start,
including pooled-process reuse: `PLAYWRIGHT_CLI_SESSION=livecraft-<session ID>`.
It also ensures a `.playwright` workspace marker exists for scoped CLI discovery.
Keep skill content aligned with the browser feature contracts.
