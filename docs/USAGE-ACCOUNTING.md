# Session usage and cost accounting

This document records what Pi session data says about usage and cost today, and what it cannot establish. It is a reference for future work on paid-token versus subscription accounting; it is not a billing implementation contract.

## What is stored

Pi assistant messages identify the `provider` and `model` that produced each response and persist response usage, including:

- input, output, cache-read, and cache-write tokens;
- a cost breakdown and `cost.total`;
- sometimes an optional `cost.totalFromProvider` flag.

The session also persists model-change entries. `get_session_stats` aggregates usage from the full session, including assistant responses, tool-reported model work, compaction generation, branch-summary generation, and standalone usage entries. Switching provider or model does not reset the total.

Livecraft currently receives that aggregate through Pi's public `get_session_stats` RPC. The chat status strip displays `snapshot.stats.cost` as a US-dollar amount rounded to two decimal places. It is therefore a cumulative usage value across the model calls represented in the session, not a provider-wide account or invoice total.

## What “cost” means

The numeric cost is not equivalent to money charged to the user.

Providers and models can use different accounting paths:

- A subscription-covered provider may report zero cost.
- Pi may calculate an estimated value from the model catalog's list price.
- A provider may report an amount itself.
- A model without a known catalog price may report token usage with zero cost.
- A custom or proxied provider may have accounting semantics different from a built-in provider.

When `cost.totalFromProvider` is `false`, the amount was not supplied directly as the provider's final total and should be treated as an estimate. When the field is absent, Livecraft has no additional provenance for the amount. Even `true` does not identify the user's payment arrangement: a provider can report calculated usage value for an OAuth/subscription request as well as for a metered request.

Livecraft currently discards this provenance and adds all non-missing `cost.total` values into one displayed aggregate. It does not label portions as paid, estimated, subscription-covered, or unknown.

## Missing billing-mode information

The persisted `provider` and `model` are not enough to determine how usage was paid for. Several providers can be accessed through multiple authentication or billing modes, and the same provider/model can be subscription-covered for one request and metered for another.

To distinguish actual spend from plan-covered or estimated value, the response-time record needs an explicit, trusted classification. A future schema could capture, for each billed operation:

- provider and physical model;
- token and cost values as reported or calculated;
- cost provenance (`provider`, `catalog_estimate`, or `unknown`);
- billing mode (`subscription`, `metered_api_key`, `credits`, or `unknown`);
- optionally, the credential/account identifier in a non-secret, stable form;
- the amount confirmed as billable spend, separately from estimated usage value.

Historical sessions should remain classified as unknown where this information was not persisted. Inferring it only from today's provider name or model catalog would misclassify providers that support several billing modes and earlier authentication configurations.

## Practical display guidance for future work

Keep these concepts separate:

- **Charged / billable** — an amount confirmed to represent metered spend.
- **Estimated API value** — a catalog-price estimate for requests that may be subscription-covered.
- **Plan-covered** — usage known to consume subscription quota rather than metered spend.
- **Unknown** — historical or custom-provider usage without trustworthy billing metadata.

A mixed session may contain all four. A single `$X.XX` figure is insufficient for that session and should not be presented as actual money spent unless the underlying records establish it.

## Known source boundaries

- `get_session_stats` returns one aggregate `cost`; it does not split the total by provider, model, billing mode, or provenance.
- Assistant and usage entries retain per-operation provider/model and usage detail.
- Livecraft's frontend currently consumes only the aggregate for the chat status strip.
- Per-response and compaction displays read Pi's persisted usage, but neither currently carries explicit billing mode.
- Tool-reported nested model usage is included only to the extent Pi adds it to session accounting.

## Follow-up questions before implementation

1. Is Pi willing and able to persist billing mode and credential class at response time through its public protocol?
2. Should estimated list-price value remain in a separate aggregate when the model cost is known but the billing mode is unknown?
3. Which providers expose reliable signals for OAuth/subscription versus API-key/metered access?
4. Should model/catalog price estimates be shown per provider/model, or only as one session-wide estimated-value total?
5. How should compaction, branch summaries, cache warming, and nested tool-model usage be labeled?
6. What is the migration behavior for historical sessions without per-operation billing metadata?
