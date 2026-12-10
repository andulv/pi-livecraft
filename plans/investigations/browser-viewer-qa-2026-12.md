# Browser viewer QA audit

Point-in-time investigation: 2026-12-10. This is a QA audit of the Browser pane
viewer, not an implementation contract. The viewer was exercised live (driving the
running app with `playwright-cli`) and reviewed in source. No behavior was changed
by this audit.

## Coverage

Verified working live: tab picker (open / Escape / outside-click / focus restore),
JS dialogs (show → answer → dismiss), wheel scroll, keyboard input, reload,
new-tab (auto-switch + interactive + address focus), close-tab (fallback),
address-bar navigation + normalization, viewport presets + "Custom W×H" display,
zoom Auto/100%, Interact toggle, and frame width-fitting. The core is solid; the
findings below are edge cases, performance notes, and UX polish.

No memory leaks were found (observers, timers, listeners, and socket subscriptions
all have cleanup paths), and there are no per-frame React re-renders (frames bypass
state; `status`/`ui` updates are event-bounded).

## Bugs

- **B1 · Pointer release can be missed on cancel/lost-capture** —
  `src/features/browser/BrowserPageView.tsx` (pointer handlers). *(low–medium)*
  `handlePointerDown` calls `setPointerCapture` and only sends `mouseReleased` from
  the image's `onPointerUp`. Pointer capture retargets a normal release outside the
  image, so the common case is fine — but `pointercancel` / `lostpointercapture` are
  not handled, so a cancelled pointer (touch takeover, element removal mid-drag) can
  leave the page believing a button is still held.
  *Fix:* handle `pointercancel` (and lost capture) by dispatching `mouseReleased` at
  the last known coordinates, guarded by press state to avoid spurious releases.

- **B2 · Invalid address-bar input resets silently** —
  `src/features/browser/BrowserPageView.tsx` (`navigate`) + `browser-url.ts`.
  *(low–medium)* When `normalizeBrowserUrl` returns `null` (empty input, or a
  rejected scheme like `javascript:`/`data:`), `navigate()` restores the previous
  URL with no explanation; the user's typing just vanishes.
  *Fix:* show a transient validation message ("Only http(s) addresses can be opened
  here") for non-empty rejected input instead of a silent reset.

- **B3 · IPv4 normalization doesn't range-check octets** — `browser-url.ts`. *(low)*
  The local-host regex treats `999.999.999.999` as local and forces `http://`,
  producing a URL that then fails to navigate.
  *Fix:* validate each octet is 0–255 before classifying as local.

- **B4 · `setBrowserViewport` failures are swallowed** —
  `BrowserPageView.tsx` (`selectViewport`). *(low)* `.catch(() => {})` leaves the
  selector showing a preset the page isn't actually using.
  *Fix:* surface the error (reuse `actionError`) and let the selector snap back to
  the real `status.viewport`.

- **B5 · `localStorage` access is unguarded** — `BrowserPageView.tsx`
  (`readStoredViewportChoice` / `selectViewport`). *(low)* Privacy/security modes
  make these throw, breaking render or selection.
  *Fix:* wrap in try/catch with a default-choice fallback.

- **B6 · Lifecycle errors aren't shown inline in the viewer** —
  `BrowserPageView.tsx` error row. *(low)* `lifecycle.error` renders in
  `BrowserView.tsx` and `BrowserSessions.tsx`, but not in the viewer toolbar where
  the action happened. Visible somewhere in the pane, just not adjacent to the
  control.
  *Fix:* also render `lifecycle.error` in `BrowserPageView`, or anchor it near the
  failing control.

## Performance

- **P1 · Sidebar polls tabs for every session, viewed or not** —
  `BrowserSessions.tsx` (`BrowserSessionTabs`) → `use-browser-tabs.ts`. *(medium)*
  Each session row mounts its own 3s poller, so N browsers = N+1 tab requests every
  3s (plus the 5s session poller). The backend dedupes concurrent reads and caches
  1s, but distinct `browserId`s are separate requests. Fine for 1–3 browsers; scales
  poorly.
  *Fix:* poll the selected/viewed session at 3s and unviewed sessions at a longer
  interval (or only on inventory refresh).

- **P2 · Hover probes run every 100 ms even read-only** —
  `BrowserPageView.tsx` (`handlePointerMove`) → `viewer-socket.ts`. *(low)* Cursor
  mirroring sends a hover every 100 ms regardless of Interact mode; each triggers a
  backend `Runtime.evaluate`. Bounded (one in flight per viewer, latest wins), but
  constant CDP work just to draw a cursor.
  *Fix:* lower the rate when idle, or skip the probe when the cursor is unchanged.

- **P3 · Wheel batching drops the trailing delta** — `BrowserPageView.tsx` (wheel
  handler). *(low)* Wheel events coalesce on a 50 ms timer; if interaction ends
  before the flush, the final delta can be lost (minor scroll jitter).
  *Fix:* flush pending delta on teardown/blur.

## UX

- **U1 · "Session list" leaves the picker dropdown open** —
  `BrowserTabPicker.tsx`. *(low)* The button calls `onShowSessions` without
  `setOpen(false)`, so the dropdown stays open over the surface it switched to.
  *Fix:* close the picker and restore focus to the trigger when switching surfaces.

- **U2 · Auto zoom leaves dead space below wide pages** — `browser.css`
  (`.browser-frame`). *(low, by-design)* Fit-to-width on a wide page in a narrow
  pane yields a short frame with empty canvas below (measured: frame 435×215 in a
  435×553 container). Expected, but can look unfinished.
  *Fix:* consider a fit mode that also centers, or a hint; no code change strictly
  required.

- **U3 · Viewer close-tab (✕) lacks a danger cue** — `BrowserPageView.tsx` toolbar.
  *(low)* The sidebar's close control gets a danger hover (`.browser-close-control`),
  but the viewer's ✕ uses the neutral `.browser-icon-control`, so a destructive
  action looks identical to "+".
  *Fix:* apply the danger hover style to the viewer's ✕.

- **U4 · Picker has no focus trap** — `BrowserTabPicker.tsx`. *(low)* Tab can move
  focus out of the open `role="dialog"` menu. Mitigated by "tabbing outside dismisses
  it", so acceptable — but a true menu/dialog primitive would be more robust.
  *Fix:* optional; trap focus or adopt an accessible menu pattern.

- **U5 · Keyboard forwarding only exempts paste** — `BrowserPageView.tsx`
  (`handleKeyDown`). *(low, likely intentional)* Ctrl/Cmd+A/C/X etc. are forwarded
  to the page (and `preventDefault`ed) while focused on the frame. Browser-like and
  probably deliberate, but worth confirming it doesn't block expected viewer-level
  shortcuts.
  *Fix:* none if intentional; otherwise whitelist a few viewer shortcuts.

## Shortlist

Highest-value items: **P1** (polling scale), **B2** (silent address reset),
**B1** (pointer cancel), **U1** (picker stays open).

## Resolution

Follow-up the same day, against the shortlist:

- **P1** — fixed: unviewed browsers in the session list now poll tabs every 15s
  instead of 3s (`d138becd`).
- **B2** — fixed: a rejected non-empty address shows a validation message instead
  of resetting silently, and a fresh submission clears the stale error; verified
  live (`5829032e`).
- **B1** — fixed: pointer cancel / lost capture now release the page button, so a
  cancelled drag cannot leave it believing a button is held (`5f964ec7`).
- **U1** — not a real defect. Verified live: clicking "Session list" clears the
  selection, which unmounts the viewer and the picker together, so the dropdown
  does not stay open and the proposed fix would be a no-op. The only residue is
  that focus lands on the page body after the switch — standard browser behavior
  when the focused element is removed. Left as is by choice.

Second batch (B4, B6, P2, P3, U2, U3):

- **B4** — fixed: a failed viewport resize now surfaces its error in the viewer's
  error row instead of being swallowed; the selector mirrors `status.viewport`, so
  it falls back to the page's real size on its own (`9ef6c5a8`).
- **P3** — fixed: the wheel handler's teardown now flushes a pending coalesced
  delta instead of discarding it, so a teardown right after scrolling no longer
  drops the last input (`42dbeda9`).
- **U3** — fixed: the viewer's close-tab ✕ now carries `.browser-close-control`
  for the danger hover, matching the sidebar; verified live (`27a16c38`).
- **B6** — not a real defect. `SelectedBrowserPage` already renders
  `lifecycle.error` directly above `BrowserPageView`, so lifecycle failures are
  visible in the viewer area. The proposed "also render it in BrowserPageView"
  would show the same error twice. Left as is.
- **P2** — intentional trade-off, not a defect. Read-only hover probes power
  cursor mirroring ("the pointer sits on this page either way"), fire only on
  pointer movement, are throttled to 100 ms, and are bounded backend-side (one
  query in flight per viewer). Slowing or skipping them degrades the feature.
- **U2** — by design. Fit-to-width top-aligns the frame, matching a real browser;
  the empty canvas below a wide page in a narrow pane is expected. The finding
  itself notes no code change is strictly required. Left as is.