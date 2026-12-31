# Rescue baseline evidence

Original master: `2ed47b1995349b8792d5039057076ec4284584bd`.
Prior A* source: `git show 2ed47b1^:public/lib/astar.js` (existing licensed
725-line source; restores dangling external symlink without introducing a new algorithm).

**Node v24.24.0, npm 11.21.3, Express 4.22.3, Socket.IO 4.8.4, Mocha 11.8.2.**
The browser receives the matching Socket.IO client from the server. Two Socket.IO
compatibility changes: room Set size, and `socket.to(room).emit` for peer routing.
The dev-only automatic hotseat/start clicks were removed. Unfinished Siege is
disabled in settings and the browser menu; existing implementation remains.

First run of legacy unit suite: 114 passed / 7 failed. Five failures were ambiguous
exception assertions on modern Node; changed to actual regex matchers. Two wind
failures came from the test importing Weather instead of Random, plus a reversed
neutral/non-neutral predicate in Weather. Correctly mock and restore Random and
fix predicate to match existing test specification. Rerun: **121 passed**.

Actual local Chromium initial screen, hotseat game creation (15x8 map, 9 units),
two independent browser lobby invitations and game creation tested; no page
errors. Seed 42 for two independent original game clients:

| Scenario | Half-turn checkpoints matched | RNG draws matched | Ignitions | Max tiles burned/on fire |
| --- | ---: | ---: | ---: | ---: |
| No fire, 8 turns | 17 | 12 | 0 | 0 |
| Fire, 8 turns | 17 | 45 | 2 | 4 |

This does NOT reproduce the reported historic desynchronization. Both clients
ran the real rules rather than duplicate models. Captured state excludes
UI-specific/fog-rendering caches; the test-only recorder sees shared game state,
which must not be exposed to automated player agents.

No deployment, account changes or public hosting. The legacy relay remains
insecure (unvalidated client actions, replay/turn ordering, reconnect state,
client visibility) and is not a production multiplayer architecture.

Movement scenarios from seed 42 (two independent browser processes, choices
from each player's visible friendly units and legal moves):

| Scenario | Half-turn checkpoints matched | RNG draws matched | Ignitions | Max tiles affected | Ending |
| --- | ---: | ---: | ---: | ---: | --- |
| No fire + movement | 15 | 10 | 0 | 0 | Natural victory |
| Fire + movement | 17 | 40 | 2 | 4 | Natural victory |

Current suite: 122 unit tests, including a new Siege-disabled regression.
The former sync issue is not disproved; expand seeds and targeted cases.

## Durable room proof

Automated Miniflare 4.20260730.0/workerd integration passed, using actual
SQLite-backed Durable Objects and two independent WebSocket clients. It verifies
room-scoped identities, strict commands, alternating turns, duplicate/stale
sequence rejection, opponent filtering, room isolation, and persisted state
after destroying and recreating the runtime. Hibernation-compatible handlers
are implemented but hosted inactivity eviction is untested. This is a toy
protocol, not a migrated game; see [prototype/room](../prototype/room/README.md).

## Next milestone

Expand the seeded browser regression to targeted hidden-enemy, fire propagation,
and order-dependent action cases. The legacy seeded RNG is deterministic only
if call order stays identical; the peer relay still trusts each client. Before
hosting publicly, extract the real simulation from the Crafty event layer,
with a stable ordered action contract, authoritative state, deterministic RNG,
and separate player-specific observations. Test those observations against
fog-of-war and avoid passing shared diagnostic state to player agents.

## Shared player API

Seed 42: two real independently connected browser clients made 33 legal JSON
commands over seven decision turns, completed a natural victory for player 1,
with nine hidden-enemy observations and no private-enemy field leak detected.
~4.87 seconds play time (excluding startup), no page errors. Rejects false unit
IDs, extra claimed side and disabled Siege. The existing peer relay is still
not an authentication boundary; the contract is a foundation for the native
authoritative host, not an implementation of it.

## Stress synchronization

Seed 42, clock offsets of ±5 minutes and a 150ms test-only relay delay,
visible-information movement with mixed unit actions and weather: no-fire
23 matching immutable checkpoints / 14 RNG draws; fire 23 / 50. Both
natural victories. Fire case had one ignition, five affected tiles and
a real contact/battle at half-turn 3.5 against three enemies hidden before
the decision. Rain and wind exercised. Checkpoints include supplies,
movement queues, actions and battles. Additional seeds 7 and 99 both ended
in natural victories with/without fire (15/19 and 23/15 matching checkpoints). The historic
divergence still has not been reproduced; no RNG ordering fix was warranted.

Inactive JSON clients no longer get live enemies or transient terrain fields
through stale visibility caches; a browser probe rechecked the natural
victory, across seven decision turns, 33 commands and 9 hidden-enemy
observations, with no errors. This is deliberately conservative pending
round-by-round authoritative knowledge modelling.

Final stress matrix, immutable shared snapshots, relay delay 150–180ms and browser clock offsets ±5 minutes, all six natural victories:

| Seed | No-fire checkpoints / draws | Fire checkpoints / draws |
|---|---:|---:|
| 42 | 23 / 14 | 23 / 50 |
| 7 | 15 / 9 | 19 / 46 |
| 2026 | 19 / 11 | 23 / 26 |

122 matching half-turn checkpoints and 156 exact RNG draws. Verified actual
blind-contact battles (seed 42 fire and seed 2026 both cases), rain while fire
was active (seed 7, nine checkpoints and 18 rain-handler RNG calls), movement,
capture/pillage/sack and mixed action order. Historical divergence remains open.

## Native rules and authoritative room

The build uses the original vendored Crafty core and game scripts in an isolated
static ESM closure; only presentation is adapted. No runtime eval or duplicate
rules. Replay of actual browser action logs deep-equaled 15/17 normalized
half-turn snapshots including actual supplies, movement queues, action
history and battle membership; this is not exhaustive serialized-state parity. A simple,
observation-only headless strategy won seed 42 after 43 accepted actions and
eight turns in ~4–6s. Three engine tests pass (multi-match isolation, private
views, validation, natural victory and deterministic replay continuation).

Miniflare/workerd actual Generals room test passed natural victory after 43
validated actions, two ignitions, 246 hidden-enemy assertions, cross-room and
invalid command rejection, persistent event log, full runtime reconstruction
and continued play. Reference match agreed at every returned frame. Two
independently connected Chromium WebSocket clients likewise finished after 43
commands and two ignitions, with 46 private inactive frames, browser reconnect
and 7.3s play time excluding startup. The diagnostic player UI also completed
that same 43-action match through rendered map/button clicks (~10–15s), including
reconnect. A changed rules-source hash was rejected with HTTP 409, and the
original exact rules build subsequently restored the same persisted match. This is proof of the new transport and same rule code, not the
original rendered UI's full migration. Hosted idle
hibernation, long/large matches, account/invitation lifecycle, all old options,
and production auth/security remain unverified. No public infrastructure used.
