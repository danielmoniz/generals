# Immediate route previews from player knowledge

The route is a **local presentation prediction**, not an optimistic game-state
mutation. The authoritative room still owns orders, actual movement, combat,
weather, RNG, turns, visibility and persistence. The client sends the same
destination and command, never a path, terrain, or trusted state.

- The server sends an active side's compact known movement weights, last-known
  active fires, currently visible enemy positions/engagement, own positions and
  own retreat blocks. It sends no planning input to an inactive side. Dynamic
  terrain in fog is last-known; unseen enemies never contribute influence.
  A route can still encounter an unknown army at actual turn execution.
- `public/src/route_planner.js` and the original `public/lib/astar.js` are the
  same source for the authoritative validator and browser preview. No full
  simulation or second implementation of route rules is shipped in the client.
  Per-unit graph scratch storage is reused only within the current server
  observation. Direction, cardinal perimeter, direct visible attack, engaged
  armies, starting adjacency and occupied-friendly exceptions are preserved.
  City supply remains an independent rule.
- A pending route is keyed to the current revision and selected unit. Selecting
  another unit does not display or mutate that route. A newer revision from
  another tab discards the preview immediately; a correlated receipt is still
  required before sending again. Rejection restores the authoritative display.
  No automatic resend, including queued waypoints. Reconnection discards
  speculative display and loads the server's actual frame.
- Optional decimal `requestId` (1–15 digits) correlates a command's receipt on its
  originating socket only; old clients may still send `{seq,command}`.
  A stale correlated command receives the latest side-specific frame and an
  error carrying that ID. The identifier is not trusted as identity,
  authorization, persistence, or game state. Acknowledgements remain subject to
  the existing frame-size bound, role token, revision, command validation,
  origin, Access and budget policies.

## Local measurements

Warm local Workerd WebSocket round trips (24 accepted route edits per size,
3 seeds, alternating old historical-adjacency candidate and new candidate;
no WAN, cold wake or browser render time):

| Map | Old ACK p50/p95 | New ACK p50/p95 | Local preview CPU p50/p95 |
| --- | --- | --- | --- |
| Tiny | 29.80 / 69.26 ms | 33.77 / 130.71 ms | 0.37 / 6.74 ms |
| Small | 105 / 204.59 ms | 101.72 / 226.17 ms | 2.41 / 9.61 ms |

All compared authoritative paths matched exactly. Largest private frame in
this small benchmark: Tiny 43,662 B (old 43,024 B), Small 96,062 B (old 94,393 B);
the 256 KiB host cap remains unchanged. Shared-host timing is noisy, not an
assertion that server ACKs are generally faster. The preview avoids waiting
for that ACK; the actual local browser regression injects a five-second delay,
compares all colored tiles before and after confirmation, checks queue/reject/
reconnect and competing same-role tabs. The benchmark script is
`node prototype/room/known-route-bench.mjs /path/to/historical-adjacency-checkout`
after generating headless and visual assets in both checkouts.

Do not deploy without separate authorization. New source/rules hash means
previous persisted rooms cannot be replayed with this build. Use a fresh gated
test room and retain existing private canary settings and rollback protections.
