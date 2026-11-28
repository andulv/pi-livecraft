# Copilot 429s and retry handling

Investigation: 2026-11-28. Follow-up deferred. This is a record of observations and options, not a decision to change retry behavior or modify Pi itself.

## What GitHub actually returned

The first captured `github-copilot` 429 for `mai-code-2` in the affected session was at **20:57:06 UTC**. Pi exposed `Retry-After: 1`, `x-github-request-id`, and `x-request-id`. The request IDs are in the local session entry and are intentionally not copied here. None of the inspected session, weekly, request-count, token-limit, or rate-limit-policy headers was present in the sample.

`Retry-After: 1` means wait one second before another attempt; it does not give a sustained requests-per-second limit or promise that the next request will succeed. Pi's default first agent backoff is already two seconds, so a `Retry-After` gate would not have added a delay for this sample. The capture is one response from Pi's normalized HTTP hook, not evidence about every Copilot response or about headers the transport did not expose.

The Livecraft Copilot bar reports monthly account quota, not service throttling. Monthly quota can remain when a model request gets a 429. GitHub does not publish a verified MAI Code 2 requests-per-second ceiling. Its VS Code client reads separate session and weekly headers when supplied; the captured response did not include them.

- [GitHub Copilot usage limits](https://docs.github.com/en/copilot/concepts/billing-and-usage/individuals/usage-limits)
- [GitHub Copilot troubleshooting](https://docs.github.com/en/copilot/how-tos/troubleshoot-copilot/troubleshoot-common-issues)
- [VS Code Copilot response-header parser](https://github.com/microsoft/vscode/blob/main/extensions/copilot/src/platform/chat/common/chatQuotaServiceImpl.ts)

## What the session showed

The active branch of the affected session, “We have various tools and extensions here in…”, was inspected via Pi RPC `get_entries`. At the time of the earlier review:

- 22 user messages had generated 581 successful model turns (572 ending in tool use), plus 59 recorded 429s. These are saved Pi turns, not a raw HTTP trace or account-wide traffic.
- The last three submissions reviewed, from 19:50:29 to 20:01:41 UTC, produced 17 successful calls and 18 recorded 429s. The busiest rolling minute had eight saved attempts, six of them 429s. Multiple failures occurred without a new user message.
- Two manual retries were about 57 seconds and 2 minutes 49 seconds past the previous displayed retry time. Both got through before another 429 after more tool turns. Some automatic retries also got through. There is no evidence that the user clicked too soon or that failed retries extended GitHub's cooldown.
- No compaction was recorded. Successful calls in those submissions reported about 660k context tokens apiece, mostly cache reads. A prior cache miss reported about 621k fresh input tokens in one call. Tool cadence and a large repeated context are better leads than a proven requests-per-second breach; we do not know how GitHub weights cached tokens or what else was using the account.

A useful comparison is a fresh session in the same workspace with the same model, a short handoff, and similar tool work. This tests the context-size hypothesis without conflating it with a model switch. Pacing retries does not shrink the request.

## Which layer does what today

| Layer | Current behavior |
| --- | --- |
| Pi agent-level retry | Retries the failed assistant turn with prior tool results still in context. Defaults to three extra attempts with backoff of 2, 4, then 8 seconds. In an offline Copilot-compatible test, it ignored `Retry-After: 40`. Pi emits `auto_retry_start` and `auto_retry_end`. |
| Pi provider-level HTTP retry | Retries inside the provider adapter before a failed assistant turn is surfaced. The tested Copilot Responses path can honor `Retry-After` if this layer is enabled. `retry.provider.maxRetries` defaults to `0`; `retry.provider.maxRetryDelayMs` defaults to `60000`. When both layers are enabled, one HTTP retry and three agent retries can produce up to eight HTTP attempts for one failing turn. |
| Livecraft | Logs and shows failures, tracks retry activity and sidebar status, and shows a toast if Pi's retries fail. The error card's **Retry** resends the preceding user text as a new follow-up, without attachments or a cooldown check. It is not a continuation of the failed call and may cause the model to repeat work. Livecraft has no automatic provider retry loop. |
| Bundled Copilot extension | `pi-extensions/copilot-rate-limits.ts` adds a short hint to the existing error and saves one allowlisted header sample on the first Copilot 429 after each session activation. The `pi-livecraft.copilot-429` custom entry is readable with `get_entries`, hidden from model context, and contains neither prompts nor credentials. No extra traffic or retry changes. |

Offline tests with the installed Pi and synthetic Copilot-compatible responses found that agent retry skipped `402 payment_required`, `400 billing_hard_limit_reached`, and `429 insufficient_quota`, but retried `429 rate_limit_exceeded` and `503 overloaded`. These results apply to those error forms; a provider can present an exhausted quota as a generic throttle.

Relevant changes already committed: `fcfc02b` (monthly quota parsing), `271109e` (error hints), and `25f5a2c` (one-shot header capture). For future captures, the extension must be loaded in a fresh Pi process; a browser refresh is not sufficient.

## Options for later

- **Leave behavior unchanged for now.** Keep diagnostics and the visible deadline. Use the saved request IDs if GitHub Support needs to identify the throttle. Measure another case before assuming the one-second value applies to every 429.
- **Disable Pi's standard retries.** In project `.pi/settings.json`, `retry.enabled: false` and `retry.provider.maxRetries: 0` disable the two layers for that project, including useful retries for transient 5xx responses. There is no public Pi setting or extension hook to veto a retry by status code. Do not use a run abort or relabel billing errors as a substitute for a retry policy.
- **Extension-owned HTTP retry.** With both built-in layers disabled, a provider extension can wrap the adapter's injectable `fetch`. An offline probe resent the same HTTP payload once on 503 and passed 429 and 402 through without a retry. A production policy could allow one short cancellable retry for selected transient HTTP failures before streaming, without replaying a prompt or completed tools. Adapter compatibility, cancellation, and retry visibility need testing. Unwrapped adapters would have no automatic retries under those settings.
- **Avoid a generic pre-request cooldown.** An offline test proved that `after_provider_response` can record a deadline and `before_provider_request` can wait for the remainder, with cancellation, without changing Pi's retry count. The hook cannot distinguish a retry from a new prompt and would also delay matching user-initiated requests without a visible explanation. It is not implemented.
- **Optional manual scheduling.** A user-triggered **Retry when ready** action could show a deadline and cancel control without silently holding future requests. In Livecraft that would still send a new follow-up, not resume the failed assistant turn.

If retry work resumes, start with offline fixtures for a transient 503, a 429 with and without a server wait, a hard billing/quota error, and cancellation. Verify the number of HTTP attempts, whether the exact payload is retried, and what Livecraft shows. Do not provoke a real rate limit to validate behavior.
