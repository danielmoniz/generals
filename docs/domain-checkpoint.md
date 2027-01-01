# Explicit domain checkpoints — local candidate, not hosted

Purpose: reduce cold reconnect/hibernation latency without replacing gameplay, the authoritative accepted event log, or existing compact-turn replay. This is an isolated implementation from `8183027`; no existing hosted room, schema, cap or deploy has been changed.

## Format and boundary

- Schema version 1, exact rules hash, seed/options, event sequence; only completed-turn boundaries. An explicit data-only schema describes mutable fields of terrain and settlements (including supply and remembered state), seeded army IDs, path coordinates and undo paths, dynamic fire, flags and sack indicators, battle membership and retreat data, RNG/Weather/Victory, current turn, reports, selection, and both visibility grids.
- The original seed regenerates the fixed map and initial component instances. Stable entity IDs and the original allocator counter preserve dynamic creation ordering. New dynamic entities are reconstructed through the original known Crafty constructors/handlers in that order. Pathfinding graphs and legal-action caches are rebuilt; no function serialization, generic object-graph serialization, source fingerprints or eval. New unmapped entity fields, unsupported values and malformed records fail closed. Future rules changes still require state-schema review and parity tests; the exact rule hash is a hard compatibility boundary.
- Rule/visibility digest plus fresh legal-action digest must match before using a restored checkpoint. The subsequent accepted suffix still executes through the original rules. No checkpoint is ever sent to or accepted from a player.
- SQLite keeps one optional state row, capped at 768 KiB UTF-8, written on completed turns after at least 10 accepted events since the previous row (local-only `GENERALS_DOMAIN_CADENCE=1` measures every-turn tradeoff). Accepted event, optional compact record and state row are in the same synchronous transaction. The original event log is never pruned. A bounded/unsupported state row is skipped; the prior replay mechanism remains usable.
- Row envelope binds format/rules/sequence, record content, authoritative event prefix and compact prefix using synchronous two-word corruption checks. This guards accidental corruption in trusted internal derived storage, not an authorization or malicious-database boundary; only validated, server-created records are considered. Invalid rows are removed and load falls back to existing compact replay or full chronological fallback. Existing room deletion clears the new derived table if present.

The default is off. Local compact-enabled runtime accepts `GENERALS_DOMAIN_CHECKPOINTS=1`; hosted use additionally requires the narrowly scoped owner-only opt-in and fresh-room marker documented in the [private Small checkpoint canary](private-small-checkpoint-canary.md). This staged candidate is not deployment approval. Rule hash changes imply fresh rooms, not live migration.

## Reproduce

```sh
npm run headless:build
node --test prototype/headless/domain-checkpoint.test.mjs
node --test prototype/room/domain-checkpoint.test.mjs
```

The headless tests run the synthetic known same-turn retreat/re-entry fixture through each completed-turn checkpoint and suffix, including active battles, then compare snapshot, both private views including freshly enumerated legal actions, and accepted chronology to original/compact replay. They also reject partial-turn, wrong-rule, bad RNG/field/legal-action digest and missing compact prefix. The workerd test uses a real local persisted SQLite DO and two independent authorized WebSocket clients. It verifies a valid state row survives close/reopen, true socket hibernation eviction, exact frame continuation, and corruption/incompatible rule/invalid prefix/invalid compact-index fallback without altering any accepted event. No owner match is used.

The independent full-length workerd benchmark is maintained separately in the `bench/checkpoint-workerd-2027-01-01` branch. It compares the exact same synthetic Tiny/Small trajectories and accepted-event hashes across baseline and candidate, with true DO hibernation and full runtime restarts. Results must be read as local measurements, not a hosted CPU or free-tier guarantee.
