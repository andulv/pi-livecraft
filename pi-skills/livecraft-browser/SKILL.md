---
name: livecraft-browser
description: Use playwright-cli for browser work in Livecraft. Each agent has its own named browser session; the human can view and interact with its tabs in Livecraft's Browser pane.
---

# Livecraft browsers

Use the installed `playwright-cli` (0.1.23 or newer). Do not install or upgrade it
without the user's approval.

## Your browser

Livecraft sets `PLAYWRIGHT_CLI_SESSION` to a unique name for your Pi session and
creates the workspace's `.playwright` marker. Run commands from this workspace
(or its subdirectories). Changing to a different Playwright workspace changes
which browser your commands address.

Check `playwright-cli list --json` first. If your named session is already open,
reuse it; otherwise launch it:

```bash
playwright-cli open --browser=chrome && playwright-cli goto http://localhost:3000
```

When the next steps are already known, run the action and its check in one
`bash` call with `&&`. Stop for a model decision when the result determines
what to do next.

Choose the smallest result that answers the question:
- To find an unfamiliar control, use `snapshot`. If the snapshot is large,
  inspect the relevant section rather than returning the whole page.
- To check a known fact, use `eval` or `run-code` to return just that fact
  (for example, the selected tab or whether a panel overflows).
- To judge appearance, take a screenshot and inspect the relevant region.
  A screenshot saved for human review does not need to be read back into
  model context. For viewport sweeps, save all requested views but read
  only those needed for the visual check.

Use `tab-new`, `tab-list`, and `tab-select` for multiple pages. Tabs share the
browser's login/storage. Do not repeatedly run `open`: it replaces that named
browser session and loses temporary state.

For a separate browser/account, explicitly use an additional name consistently:

```bash
playwright-cli -s="${PLAYWRIGHT_CLI_SESSION}-second" open --browser=chrome
playwright-cli -s="${PLAYWRIGHT_CLI_SESSION}-second" snapshot
```

Livecraft discovers Chromium browsers in the current workspace. The human chooses
which session and tab to view; do not assume they automatically follow your selected
tab. Coordinate before both of you interact with the same page.

The human can also open a browser for you from Livecraft's Browser pane. It carries your
session name, so your next command addresses it — check `playwright-cli list` before `open`,
which would replace that browser and lose their tabs and unsaved state.

## Ownership and cleanup

- Do not attach to another agent's browser or reuse its session name.
- Leave useful tabs open for human review unless asked to close them.
- To stop your own browser, use `playwright-cli close` (or the exact named session).
- Never use bulk shutdown commands: they can affect other agents.
- If explicitly attached to an externally owned browser, use `detach`, not `close`.
- Browser profiles are temporary unless explicitly configured otherwise. Do not
  assume logins survive a stop/start.
- Livecraft only observes these browsers; closing its viewer or restarting its
  backend does not close your browser. There is no injected CDP URL to remember.
