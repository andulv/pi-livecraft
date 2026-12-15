# Right sidebar

The right sidebar keeps session and system tools close without mixing their behavior. Its rail separates current-session widgets (Session analysis, Session environment) from system widgets (Processes and sessions, Diagnostics, Pi extensions, Providers and logins) with accessible groups and compact dividers. The conversation outline is a floating control in the conversation viewport instead of a sidebar widget. The Settings action sits below the system-widget icons and opens the existing settings panel; it is not a widget. `RightSidebar.tsx` composes the rail, active panel, and accessible resizing; `App.tsx` owns the active widget and width because they affect the whole layout. Git status lives in the workspace sidebar's Git tab instead (see [workspace and sessions](/src/features/workspace/README.md) and [Git widget](/src/features/git/README.md)).

## Rail tabs

Every tab is one 44 px square with a 17 px stroke SVG icon in `currentColor`; text glyphs are not
used. A tab may add exactly one status line under the icon — `.rail-tab-value` for a number
(provider quota) or `.rail-tab-meter` for a level (context pressure) — and at most one corner badge
(`<small>`), neutral by default, `.warn` for a degraded reading, `.alert` for a fault worth
opening the panel for. Numbers that belong elsewhere on screen (context tokens and percent in the
composer, quota detail in its panel) are not repeated on the tab; the tooltip and accessible name
carry one data sentence each: `Context 93k/262k (35%)`, `Providers and logins · OpenAI Codex quota: 42% used`.
The Session environment rail tooltip names that surface before adding context usage and the active-tool count. `aria-expanded` marks the open panel, and the badge for session analysis comes from
`countFailedToolCalls` in App so it shows whether or not that panel is open.

## Adding a widget

Follow the [step-by-step guide](/docs/HOW-TO-WIDGET.md). Return here for the sidebar-specific contracts below.

Each widget automatically receives an **Open…** palette command and an assignable shortcut via `rightWidgetDefinitions`. Rendering remains explicit: do not introduce a component registry.

Width and active widget are stored in `pi-livecraft.right-sidebar-width` and `pi-livecraft.right-sidebar-widget`. Legacy Git sidebar keys are read only as migration fallbacks. Width stays between 200 and 720 px.

Panel contracts: [session analysis](/src/features/session-analysis/README.md), [session environment](/src/features/session-environment/README.md), the global [Pi extensions inventory and settings](/src/features/pi-extensions/README.md), [Providers and logins](/src/features/providers/README.md), whose cards include the [provider quotas](/src/features/providers/quota/README.md), the [Diagnostics panel](/server/features/diagnostics/README.md), which shows the backend's bounded, content-free counters and recent snapshot stages, and [Processes and sessions](/src/features/processes/README.md), which groups every Pi process, agent-launched process, unclaimed Pi child, and browser session by workspace, or flattens them into one sortable grid, with Livecraft's own runtime in a collapsible section above the filter and out of those counts; its browser rows keep their contract in the [browser feature](/src/features/browser/README.md). The diagnostics panels share one shell, primitives, and formatter set (`src/features/debug`); adding a system widget also means adding it to `rightPanelVisible` in `App.tsx`, or its panel stays collapsed at zero width. The sidebar starts collapsed when no valid choice has been saved. A stored widget that no longer exists (the retired `git`, `browser`, `pi-processes`, and `agent-processes` widgets, or the moved conversation outline) also leaves it collapsed; the retired `quotas` widget opens Providers and logins instead, which also took over its `Alt+Q` default shortcut. Registry and width behavior are covered by `test/shortcuts.test.ts` and `test/git-sidebar.test.ts`.
