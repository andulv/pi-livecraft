# Provider quotas

Provider quotas answer a practical question: how much of the current provider allowance is used? They are rendered by the provider-specific components of the [Providers and logins widget](/src/features/providers/README.md), inside each provider's card, so windows, periods, and errors group by provider. The Providers and logins rail tab shows the selected model provider's primary usage percentage.

## What it shows

- OpenAI Codex five-hour and seven-day windows, with used percentage, elapsed-period progress, and reset time;
- Anthropic Claude Pro five-hour, weekly all-model, and model-specific weekly windows with the share of the weekly limit Anthropic states each may consume, read from the OAuth usage service's generic limits array (legacy per-model keys remain a fallback) through Pi's Anthropic OAuth connection;
- banked Claude limit resets — count and each grant's label and expiry — shown display-only for the grants Anthropic's eligibility gate returns, excluding exhausted ones; redemption stays on claude.ai;
- Claude usage-credit spend state: whether credits are enabled and how much has been used;
- banked OpenAI resets — how many are available, when the soonest expires, and a confirmed "Use reset" action that redeems one through the extension's `/livecraft-quotas-reset` command (irreversible; requires an open session);
- Z.AI reset cards per quota window when ZCode is signed in on this machine — count, soonest expiry, and a confirmed "Use reset" action routed through the same command (irreversible; requires an open session). Like ZCode, each reading asks Z.AI for a reset opportunity at most as often as Z.AI allows, so cards granted on request appear without opening ZCode; when ZCode is signed in but its sign-in cannot be read (a locked OS keyring, for example), the card says so instead of hiding the cards;
- GitHub Copilot monthly usage categories, with used and total values, elapsed calendar-month progress, and reset times when available. These are account quotas, not [Copilot service rate limits](https://docs.github.com/en/copilot/how-tos/troubleshoot-copilot/troubleshoot-common-issues); a model request can return HTTP 429 even with monthly quota remaining;
- Qwen Token Plan five-hour, weekly, and monthly windows, read through the Bailian console session the official `bl` CLI stores after `bl auth login --console`; the monthly window measures its elapsed time against its subscription month, anchored at the reset date; when that session is missing or expired the card shows a "Sign in" button that runs the CLI login for the user and opens the console page in a new tab; when the CLI profile can renew the session itself (AccessKey or OAuth), the backend instead reads the usage through `bl usage token-plan` and the card recovers without a browser;
- OpenCode Go rolling 5-hour, weekly, and monthly limits from OpenCode's documented `GET https://opencode.ai/inference/go/v1/usage`, read with the Go API key Pi holds for `opencode-go`; each meter is a whole percent used with its reset time, and a meter OpenCode reports as `rate-limited` says "Limit reached". The monthly window follows the billing cycle, anchored at its reset. A key without a Go subscription (HTTP 403) is reported as such. These limits are not part of period autostart;
- OpenRouter prepaid credit from `GET https://openrouter.ai/api/v1/credits` (account-wide `total_credits` and `total_usage`; OpenRouter documents a management key, but the inference key Pi holds is accepted) as what is left of the total with a bar of the share used, plus the spend of that key today, this week, and this month from `GET /api/v1/key`, and the key's own limit when one is set. The rail shows the remaining credit in whole dollars;
- time-bound usage bars stack green, yellow, and red segments to show how much usage is within pace, close to pace, or well ahead of pace; GLM web searches retain the standard bar because their period is unknown;
- Z.AI peak-pricing hours (weekdays 14:00–18:00 UTC+8, ×3 quota; weekends exempt) on a 24-hour local-day bar: hour labels every four hours plus any peak boundaries between them — a four-hour label is left out when a peak boundary falls within two hours of it so the labels cannot collide in the narrowest panel — a red highlight while the current time is inside it, and a note stating the ×3 window in local time;
- each window's reset time beside its bar, as weekday and time within the coming week or day and month beyond it, with the full date as hover text;
- when the reading was last updated, plus the current time with its timezone, stated once so every reset time can be read against the local clock without repeating the zone on each row;
- a stale marker when the latest refresh failed but an older valid reading is still available;
- provider errors without hiding valid data from the other provider.

The widget never invents a missing limit or treats absent data as zero. An open Pi session is required to request a fresh reading. The last valid snapshot can remain visible while stale, which is more useful than replacing known data with an empty panel.

At the top of the Providers and logins panel, shown when any card has a provider component, **Autostart unused periods** (its explanation is the hover text; a line appears only when it is unavailable, overridden, or running) shares a line with the bar legend. It is an application-wide Pi extension setting. When enabled, the backend recognizes only provider windows whose reset timestamp is explicitly `null`, chooses the cheapest available model in that provider family, and sends one no-tools, no-context prompt in an isolated Pi process. It never guesses from zero usage or a missing field. One server-owned in-flight run deduplicates browser tabs; each provider is retried at most once per ten minutes if activation or verification fails. Claude model-scoped weekly windows and calendar/monthly quotas are deliberately excluded.

## Refresh behavior

The elapsed-time clock stops while the page is hidden and catches up on return. A Basalt card reads details on mount or a new quota reading and repeats only while the server reports work. Errors stop card retries until the next trigger; the open details dialog continues its own refresh schedule. Neither schedules repeated wakeups while hidden.

The panel's refresh button asks Pi for a new provider report and remains disabled while that request is running. The backend deduplicates concurrent refreshes and restores cached readings after its own restart. A successful autostart runs the same refresh once to verify that the provider now reports an active reset time.

For the rail summary, Codex and Claude prefer their five-hour windows. GLM shows its five-hour and weekly usage together when both are available. Qwen and OpenCode Go prefer their five-hour windows. Copilot uses the first quota category returned by its provider report. The percentage is expressed as used quota. A stale rail value carries an additional warning marker.

## Ownership and data flow

`App.tsx` owns the shared quota snapshot and passes it through `RightSidebar` and `ProvidersWidget` to every provider component (`components/<provider-id>.tsx`): `openai-codex`, `anthropic`, `github-copilot`, `zai`, `qwen-token-plan` (and its `-cn`, `-individual`, `-individual-cn` variants, which reuse it), `opencode-go`, `openrouter`, and `basalt`. This folder holds what they share: `QuotaParts.tsx` (reading frame, window row, pace-banded bar, reset row, autostart setting and legend), `quota-hooks.ts` (reset redemption, minute clock), `quota-format.ts`, and `quota-display.ts`, which also derives the compact rail value for the active provider. A provider's quota appears only when Pi lists that provider as configured.

Window titles come from one shared vocabulary in `shared/quota-window-labels.ts`, used by both the parsers and the panel: `5-hour limit` and `Weekly limit`, qualified when a provider splits a window (`Weekly limit · Sonnet`, `Monthly web searches`). Provider kinds and periods stay provider-shaped in the data; only the label is standard, so an older quota extension keeps rendering its own wording until it reloads.

Requests travel through `src/api.ts` and the [quotas backend capability](/server/features/quotas/README.md). Pi Livecraft's quota extension publishes a validated, versioned status payload through Pi rather than reading provider state directly from the browser.

Focused coverage: `test/quotas.test.ts`.
