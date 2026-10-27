# Right sidebar

The right sidebar keeps session and system tools close without mixing their behavior. Its rail separates current-session widgets (index, analysis, environment) from system widgets (browser system, Pi processes, quotas, diagnostics) with accessible groups and compact dividers. The Settings action sits below the system-widget icons and opens the existing settings panel; it is not a widget. `RightSidebar.tsx` composes the rail, active panel, and accessible resizing; `App.tsx` owns the active widget and width because they affect the whole layout. Git status lives in the workspace sidebar's Git tab instead (see [workspace and sessions](/src/features/workspace/README.md) and [Git widget](/src/features/git/README.md)).

## Adding a widget

Follow the [step-by-step guide](/docs/HOW-TO-WIDGET.md). Return here for the sidebar-specific contracts below.

Each widget automatically receives an **Open…** palette command and an assignable shortcut via `rightWidgetDefinitions`. Rendering remains explicit: do not introduce a component registry.

Width and active widget are stored in `pi-livecraft.right-sidebar-width` and `pi-livecraft.right-sidebar-widget`. Legacy Git sidebar keys are read only as migration fallbacks. Width stays between 240 and 720 px.

Panel contracts: [session index](/src/features/session-index/README.md), [quotas](/src/features/quotas/README.md), [session analysis](/src/features/session-analysis/README.md), [session environment](/src/features/session-environment/README.md), the [Browser system diagnostics](/src/features/browser/README.md), which groups all browser instances by workspace, and the [Pi process panel](/src/features/pi-processes/README.md), which lists every Pi process the manager owns with its memory, CPU, and RPC calls. The [Diagnostics panel](/server/features/diagnostics/README.md) shows the backend's bounded, content-free counters and recent snapshot stages. All three diagnostics panels share one shell, polling hook, and formatter set (`src/features/debug`); adding a system widget also means adding it to `rightPanelVisible` in `App.tsx`, or its panel stays collapsed at zero width. The session index is the default when no sidebar choice has been saved; an explicit collapsed choice is still respected, and a stored widget that no longer exists (such as the retired `git`) restores the session index. Registry and width behavior are covered by `test/shortcuts.test.ts` and `test/git-sidebar.test.ts`.
