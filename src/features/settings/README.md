# Settings and preferences

`SettingsPanel` exposes user-editable local preferences. `App.tsx` owns values that coordinate the application; feature-only persistence stays beside the feature that uses it.

## Current ownership

- `commands/` defines commands, default shortcuts, normalization, and conflict detection.
- `settings/` captures shortcut changes and resets them.
- `App.tsx` persists shortcuts, theme, tool, reasoning, and turn display, workspace restoration, left and right sidebar state.
- `composer/` persists drafts per session.
- `settings/ExtensionSettings.tsx` renders settings that installed Pi extensions published themselves; the values belong to Pi, not to the browser, and are read and written through the [extension settings capability](/server/features/extension-settings/README.md).
- `settings/PiSettings.tsx` views and edits Pi's own global and project `settings.json` through the [Pi settings capability](/server/features/pi-settings/README.md); the values belong to Pi and apply to the `pi` command line too.
- `settings/LivecraftSettings.tsx` edits the terminal command and resets Pi Livecraft's browser-stored preferences from the `settings/livecraft-preferences.ts` registry.

Local values stay in browser `localStorage`; never store secrets there. Readers must tolerate missing, malformed, and documented legacy values so a preference cannot prevent startup. The palette and Settings shortcuts remain fixed to keep both surfaces recoverable.

Extension settings are the exception: they live in Pi's agent directory so the same value applies to the `pi` command line, and an extension publishes its own definitions — adding a setting never requires a change here. Runtime extension rows in the Session environment panel show a settings action only when one published group can be matched to that extension. The action opens a focused dialog containing only that extension's controls; **All extension settings** switches to the full Settings → Pi extensions tab. Publishers can provide `sourcePath` for exact matching; stable extension/group-name matching keeps older definitions compatible.

## Add a preference

Keep the value with its narrowest owner, expose it in `SettingsPanel` only when users should configure it, and persist it under the `pi-livecraft.` prefix. Add a focused test when parsing, migration, or validation is non-trivial.

Read [how to add a settings tab](/docs/HOW-TO-SETTINGS.md) for the tabbed modal structure, or [commands](/src/features/commands/README.md) for palette entries and shortcuts, or [right sidebar](/src/features/right-sidebar/README.md) for widget state.
