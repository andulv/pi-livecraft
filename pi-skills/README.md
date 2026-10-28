# Pi skills

Skills Livecraft injects into every persistent Pi session it spawns.

- `livecraft-browser/` teaches the agent to attach `playwright-cli` to this
  workspace's shared browser over CDP instead of launching its own.
- `reladraw/` teaches the agent to write `.reladraw` diagrams and check them
  with the `reladraw` CLI; the viewer pane renders the files on demand. The
  skill is the upstream reladraw skill adapted for sessions (validation without
  writing `.svg` files, no self-installing) plus a Livecraft section — update
  the copy when the format changes.

`server/pi-process.ts` owns the skill paths (passed via `--skill`) and injects
the matching `LIVECRAFT_BROWSER_URL` and `PLAYWRIGHT_CLI_SESSION` environment.
Keep skill content aligned with the browser feature contracts.
