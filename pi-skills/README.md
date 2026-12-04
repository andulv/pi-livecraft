# Pi skills

Skills Livecraft injects into every persistent Pi session it spawns.

- `livecraft-browser/` teaches agent-owned named Playwright CLI browsers, multiple
  tabs, optional extra browser names, and targeted cleanup. Livecraft discovers
  and displays these browsers; agents no longer attach to a shared predicted CDP URL.
- `livecraft-openui/` teaches optional inline UI in assistant replies: when to use it, the fence, Livecraft's button semantics and the signature traps. Exact component signatures live in `livecraft-openui-components`, which the `pi-extensions/openui-components.ts` extension generates from the installed stock library at session start into `~/.pi/livecraft/skills/livecraft-openui-components/SKILL.md` and supplies through `resources_discover`. The path is fixed (no temp dir or hash), rewritten each session start so it cannot drift from the renderer, and nothing is checked in or built. The two Livecraft components and the `allowResubmit` prop are declared once in `shared/openui-components.ts`, consumed by both the frontend library and that extension.
- `reladraw/` teaches diagram authoring and validation with the `reladraw` CLI;
  the viewer pane renders `.reladraw` files on demand.

`server/pi-process.ts` owns the skill paths (passed via `--skill`).
`pi-extensions/browser-session.ts` owns browser identity at logical session start,
including pooled-process reuse: `PLAYWRIGHT_CLI_SESSION=livecraft-<session ID>`.
It also ensures a `.playwright` workspace marker exists for scoped CLI discovery.
Keep skill content aligned with the browser feature contracts.
