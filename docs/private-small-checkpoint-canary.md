# Private Tiny/Small checkpoint canary (staged only)

Not a launch or authorization to deploy. The isolated candidate retains the chronological event log, compact replay, role tokens and private views. Only a fresh room gets a compatible rules-hash/room-name marker, atomically with initialization. Existing rooms never acquire it on load. The 768 KiB optional state row uses the tested ten-event completed-turn cadence; default off. Corrupt/incompatible state falls back to compact/full replay.

## Before deployment

- Obtain new explicit time-bounded owner-only Free test approval. Verify Workers/Zero Trust Free entitlement and quota headroom, no active/pending rooms, exact existing namespace/version, successful CI and pinned bundle/rules hash. No migrations, deletes, DNS changes, outsiders or account-wide Access changes.
- Read back exact hostname-only Access app, one owner email plus account membership, JWT issuer/audience, no bypass. Disable preview/version URLs, custom domains and any alternate route. Keep workers.dev route disabled during upload. Use only hosted-worker.mjs. Preserve last compatible bundle/config for rollback. No secret in URLs, logs, source, or browser.
- Confirm live anonymous HTML, JS, assets, health, API and real WSS all fail closed, and alternate/version hosts neither serve game content nor upgrade. Disable route immediately if any discrepancy.

## Exact opt-in configuration

Use only the existing private canary hostname. Both flags must be explicitly set; all previous Access and transport boundaries remain.

| Variable | Value |
|---|---|
| GENERALS_HOSTED | 1 |
| GENERALS_ALLOWED_ORIGIN | Exact existing private HTTPS workers.dev origin |
| GENERALS_ACCESS_ISSUER / AUD | Verified existing team issuer/app audience |
| GENERALS_ACCESS_EMAILS / OWNER_EMAIL | Identical single verified owner email |
| GENERALS_SETUP_SECRET | 64-hex Workers secret, never exposed |
| GENERALS_SETUP_EXPIRES_AT_MS | Separately approved absolute deadline, at most 2h ahead at setup |
| GENERALS_HOSTED_DOMAIN_CANARY | 1 (default absent) |
| GENERALS_DOMAIN_CHECKPOINTS | 1 (default absent) |
| GENERALS_MAX_MAP_SIZE | small (Tiny/Small only) |
| GENERALS_MAX_ROOMS / MAX_EVENTS | 2 / 180 |
| GENERALS_MAX_FRAME_BYTES | 262144 |
| GENERALS_ROOM_TTL_MS / CAPABILITY_TTL_MS | 3600000 / 3600000 |

No GENERALS_ROOMS; do not set GENERALS_DOMAIN_CADENCE=1 or disable compact replay. Preserve previous rate/socket/pending caps without increase. No setup extension without new approval. Verify the exact uploaded version and protected hostname before enabling route.

## Test and stop criteria

- Start one Small (25×15) Mongols/Rome fog-on match in two independent owner-controlled browser sessions. Complete a long typical match or reach existing event cap. Verify opposing private views, illegal/stale/duplicate orders rejected, route, battle/fire/sack, victory, refresh and reconnection. Idle long enough for hibernation and measure resumed ACK. No public synthetic load.
- Record only nonsecret Cloudflare native DO invocation CPU/wall durations, errors/status class and quota usage, p50/p95/p99 by matched test window. Worker Date.now/performance.now is not a trustworthy CPU measurement during synchronous work. Independently time authenticated browser monotonic send → authoritative frame receipt → render; pending marker and WS handshake are separate. Record map, event count, action mix, warm/cold status/sample counts, never credentials/private payloads.
- Local workerd Small long-match cold first-frame p95 1.18s vs 6.02s and hibernated ACK p95 0.78s vs 6.65s are *not* hosted guarantees. Stop on privacy failure, state inconsistency, repeated errors, quota pressure or persistent multi-second delays. No larger maps or broadened tests.

## Rollback

Disable the route on any problem. Never switch incompatible rules while rooms are active. After natural expiry, restore exact compatible previous version/config with checkpoint flags absent, or keep route disabled. State rows are optional derived data, ignored when disabled; no namespace deletion or migration is required. Record exact versions, limits and evidence, and clean up only within separately authorized scope.
