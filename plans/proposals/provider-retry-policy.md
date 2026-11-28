# Own the provider retry policy in Livecraft

Status: proposed; implementation deferred. This plan is provider-independent. The [Copilot 429 investigation](../investigations/copilot-429-and-retry-handling.md) explains what prompted it, not what the policy applies to.

## Goal

Replace Pi's built-in automatic retries with one explicit policy for supported HTTP provider adapters, without modifying Pi itself. Let quota, billing, and rate-limit failures surface promptly. Retry selected transient failures at the point of the failed request, without replaying the user's prompt or delaying a later prompt.

## Proposed design

1. **Turn off both built-in retry layers when opting in.** Set `retry.enabled: false` and `retry.provider.maxRetries: 0` in the relevant Pi project settings. Do not rewrite user settings automatically. Both settings apply to the whole project, so adapters not covered by the replacement will no longer retry automatically there. Verify coverage before enabling the replacement for a workspace.
2. **Keep the policy in a dedicated extension**, tentatively `pi-extensions/provider-retries.ts`. Wrap the injectable HTTP fetch of verified provider adapters via Pi's public extension API. Delegate authentication, payload construction, and streaming to the original adapter. Start with adapters we can prove work; do not assume HTTP interception works on every adapter or on WebSockets.
3. **Start with a narrow allowlist.** Make at most one short, cancellable retry on an explicit transient HTTP failure before streaming starts, beginning with 503. Reuse the original request only if its body can be replayed. Pass 429s and recognized billing or quota failures through unchanged. Do not retry a response after streaming has begun. On cancellation, take no further attempt; if the retry fails, surface its response normally.
4. **Keep diagnostics separate from policy.** Leave `pi-extensions/copilot-rate-limits.ts` in charge of Copilot-specific hints and the one-shot header sample. It makes no retry decisions. Preserve the existing error card and manual **Retry** behavior. A request retried inside the adapter may not emit Pi's agent-level retry events, so verify what Livecraft shows before enabling the replacement.

## Why this boundary

An offline probe with both Pi retry layers off wrapped the provider's injectable fetch. The fixture sent the same HTTP payload twice for 503 and only once for 429 and 402. No Pi agent retries followed. This proves the approach for the tested Responses adapter, not for all providers.

An extension can also read `Retry-After` in `after_provider_response` and wait in `before_provider_request`, but that hook cannot distinguish an automatic retry from a new prompt. A cooldown there can make a later request appear to hang. Do not use that approach for the replacement. Likewise, aborting a whole run on 429 or relabeling the error is not a retry policy.

An explicit **Retry when ready** action remains a separate possibility. It would schedule a new follow-up in Livecraft, not resume the failed provider call.

## Validation before enabling

- Use offline fixtures for each supported adapter: success, a 503 that recovers, repeated 503, 429 with and without `Retry-After`, billing/quota failure, an error after streaming starts, and cancellation during the wait.
- Verify exact HTTP attempt counts, unchanged payload on retry, no request after cancellation, no second retry loop, and that the final error and existing Copilot hints still reach Livecraft.
- Restore the prior Pi retry settings if the replacement is disabled. Do not provoke a live throttle to validate behavior.
