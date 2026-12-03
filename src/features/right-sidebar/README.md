# Right sidebar

The right sidebar keeps session and system tools close without mixing their behavior. Its rail separates current-session widgets (Conversation outline, Session analysis, Session environment) from system widgets (Quotas, Pi processes, Agent processes, Browser sessions, Diagnostics, Pi extensions) with accessible groups and compact dividers. The Settings action sits below the system-widget icons and opens the existing settings panel; it is not a widget. `RightSidebar.tsx` composes the rail, active panel, and accessible resizing; `App.tsx` owns the active widget and width because they affect the whole layout. Git status lives in the workspace sidebar's Git tab instead (see [workspace and sessions](/src/features/workspace/README.md) and [Git widget](/src/features/git/README.md)).

## Rail tabs

Every tab is one 44 px square with a 17 px stroke SVG icon in `currentColor`; text glyphs are not
used. A tab may add exactly one status line under the icon — `.rail-tab-value` for a number
(quotas) or `.rail-tab-meter` for a level (context pressure) — and at most one corner badge
(`<small>`), neutral by default, `.warn` for a degraded reading, `.alert` for a fault worth
opening the panel for. Numbers that belong elsewhere on screen (context tokens and percent in the
composer, quota detail in its panel) are not repeated on the tab; the tooltip and accessible name
carry one data sentence each: `Context 93k/262k (35%)`, `Quotas · OpenAI Codex quota: 42% used`.
The Session environment rail tooltip names that surface before adding context usage and the active-tool count. `aria-expanded` marks the open panel, and the badge for session analysis comes from
`countFailedToolCalls` in App so it shows whether or not that panel is open.

## Adding a widget

Follow the [step-by-step guide](/docs/HOW-TO-WIDGET.md). Return here for the sidebar-specific contracts below.

Each widget automatically receives an **Open…** palette command and an assignable shortcut via `rightWidgetDefinitions`. Rendering remains explicit: do not introduce a component registry.

Width and active widget are stored in `pi-livecraft.right-sidebar-width` and `pi-livecraft.right-sidebar-widget`. Legacy Git sidebar keys are read only as migration fallbacks. Width stays between 200 and 720 px.

Panel contracts: the [conversation outline](/src/features/session-index/README.md), [quotas](/src/features/quotas/README.md), [session analysis](/src/features/session-analysis/README.md), [session environment](/src/features/session-environment/README.md), the global [Pi extensions settings](/src/features/pi-extensions/README.md), the [Browser sessions list](/src/features/browser/README.md), which groups the current workspace's tabs under their CLI browsers, shows URLs and local interaction mode, and opens the selected page in the viewer, and the [Pi process panel](/src/features/pi-processes/README.md), which lists every Pi process the manager owns with its memory, CPU, and RPC calls, the [Agent process panel](/src/features/agent-processes/README.md), which lists on an explicit Scan the processes Pi sessions launched and can kill a tree. The [Diagnostics panel](/server/features/diagnostics/README.md) shows the backend's bounded, content-free counters and recent snapshot stages. The diagnostics panels share one shell, polling hook, and formatter set (`src/features/debug`); adding a system widget also means adding it to `rightPanelVisible` in `App.tsx`, or its panel stays collapsed at zero width. The conversation outline is the default when no sidebar choice has been saved; an explicit collapsed choice is still respected, and a stored widget that no longer exists (such as the retired `git`) restores it. Registry and width behavior are covered by `test/shortcuts.test.ts` and `test/git-sidebar.test.ts`.
