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

## Rendered authoritative gate

The projection-only /game client uses original terrain, road and faction
sprites, player-safe geography, fog/remembered terrain, unit stats and bounded
own battle reports. It supports left inspection, right-click plans, Shift+right
queueing, clear, touch buttons, unit actions, end turn and surrender. Original
Crafty/jQuery remains runnable separately. Two locally created player tokens
are scoped and hashed; creation requires a private setup key and a persistent
room registry cap. The client never receives the original full-world simulation.

Final two independent real Chromium matches (seed 42) through visible controls:
33 no-fire and 43 fire commands, both natural winner 1; 2 ignitions in fire
case, 34/44 private inactive frames, 12/13 original asset URLs loaded,
reconnect, no page or console errors (~18/26s under concurrent test load).
A dynamic Aztec/Carthage room created in the UI played 17 accepted commands
across three turns and reconnected; 16 original assets loaded. It was a setup
smoke, not a claimed natural win. The legacy mouse planning probe and new
rendered planning probe passed: 15-tile route, queue, clear/replan, end turn
and inactive surrender, five exact legacy/headless path snapshots.

The native engine now replays all six stress browser matches (122 enriched
immutable half-turn checkpoints, including actual blind-contact battles and
fire/rain) exactly, with replay restoration. Two actual old approximate
reachability-overlay false positives were found (seed314 battle retreat,
seed43 ordinary no-fog move). The player API now checks advertised destinations
with the existing path planner; targeted rejected-command regressions prove
these are not offered or accepted. Existing legacy rules are retained.

Additional native matrix: seed314 Aztecs/Carthage natural victory (40 commands,
232 hidden-unit assertions), seed17 Romans/Aztecs natural victory (46, 301),
seed43 no-fog 8-turn smoke (33), seed7 small-map 2-turn smoke (12, 130).
Concurrent duplicate/competing same-role WS actions accepted once per sequence,
other room unaffected, exact restart/reconnect, setup cap and role boundaries
verified. Incomplete Northern Ontario/Idaho climate data explicitly rejected;
no invented rules. Server full-world diagnostic trace disabled and filtered
views cached per accepted revision. Rich ancillary overlays/long larger-map
play, production room expiry/revocation and hosted hibernation remain open.

Final suite: 122 original unit tests, 6 headless tests, 6 room tests (default
run), plus optional 500-event load test all passed. Final load test accepted
500 legitimate repeated replans in 119.1s, exact 28,087-byte filtered frame
restored in 5.4s after complete runtime loss; 501st action rejected before
and after restart. Full strict legal-list generation costs more than the old
approximate overlay, while targeted command replay is faster. These are
local measurements, not hosted performance guarantees.

## Local pre-host hardening

- Six lifecycle tests exercise real WS expiry/revocation/rotation, persisted room
  and action quotas, cleanup/expiry handler, exact origin, invalid setup and
  cross-room credentials, frame/event limits and stale/concurrent commands.
  Actual hosted alarms and edge access remain canary checks.
- A derived bounded completed-turn index reuses original saved turn payloads;
  full accepted events remain authoritative. Exact digest includes both private
  role projections and rule state. Mixed movement/queue/clear/fire and six
  actual retreats passed compact/full replay equality. Local SQLite migration
  (18 existing events, three checkpoints), corrupt-index fallback, reconnect
  and continuation to natural winner at event 43 passed; no rule-version bypass.
- A small-map original city-supply bug was reproduced at event 104: starvation
  disbanded the final army, then stale-unit supply processing crashed. The
  side-aware existing stop-point calculation and missing-unit guard now let the
  same 105-event match finish naturally. Three focused legacy and one complete
  native replay regression guard it.
- Original visible enemy-movement, retreat and known supply overlays are
  projected from player knowledge. No hidden dynamic cells or enemy routes
  are transmitted. Seed314 exact replay exercised 30 visible enemy arrows,
  289 supply points and a retreat marker without mutating shared state.
- Local full original and headless suites passed (125 and 11 tests). Extended
  small/medium map load and browser checks are separate opt-in diagnostics;
  deployment is not authorized or implied.

Rendered admin smoke: real room creation, rotated and revoked player token,
reconnected with replacement, three turns/18 orders, deletion, 20 original
asset URLs, no page errors. A medium map on 1300px desktop and 390px touch
viewports rendered all 627 cells with internal map scrolling and no page
overflow; explicit destination mode retained the actor when tapping a friendly
occupied legal target, then accepted that move. Five accepted orders, 12
original asset URLs, no errors.


Integrated fourth-gate default suite: 13 native room tests passed, 4 optional
workloads skipped. Final full rendered no-fire/fire wins (33/43 accepted,
14/15 original asset URLs, 34/44 inactive private frames), queue/clear
planning and admin/browser smoke passed with no page errors.

Opt-in final small-map load: 105 commands and 21 turns complete with natural
winner 1, 12 ignitions, 27 live rain/fire checkpoints, 118 hidden-unit
exclusions. All final role frames match independent rule replay. Max frame
108,691 bytes. Cold recovery at events 32/64/105: 7.9/10.2/13.3s plus
3.2s runtime boot; p95 movement/unit action/end turn 833/650/1491ms.
Medium benchmark above ran 76 commands/12 turns and exact recovery but
exceeded its old test timeout; the final 76-command timeline replays with
the current native compact and full chronology exactly (one local comparison
12.1s compact, 12.9s full). No hosted latency or CPU claim.

First GitHub Actions checkout identified two obsolete Gitlinks with no .gitmodules
entry (javascript-astar and noisejs). The empty Gitlinks are removed only
from the rescue branch; the already-vendored original `lib/astar.js` and
`lib/perlin.js` remain unchanged. This repairs standard CI checkout.

## Explicit chronological fire-order regression

The historical fix in `41d6d812` stores unit actions chronologically in
`Game.saveOnline().actions` and applies that sequence in `Game.loadOnline`.
Seed 42, real tiny-map clients: three legal ignitions in reverse unit-ID
order (side0_number3, side0_number1, side0_number0). Two independent Chromium
clients sent/received identical serialized actions and movement paths, with
exact receiver application order. All seven half-turn checkpoints and 15
RNG draws agreed. Sorting only the receiver's actions by unit ID reproduced
fire-state divergence at three checkpoints, even with equal RNG seed and count
(206503 / 15). The exact headless/compact replay test also matches state and
private views; a sorted payload is rejected against the trusted log, and a
fully reordered negative log is rejected by subsequent checkpoint digest.
The correct final fire includes (1,1), the sorted control instead includes
(2,2). No chronology/rules fix was required; the regression demonstrates
why comparing RNG counts alone cannot establish synchronization.

A separate legacy visual issue was reproduced with actual right-click
plan (12,3), Shift-right-click queue (14,4), then selecting side0_number1.
The unselected dim green route was above its reachable cyan tiles. Lowering
only the dim route z-order from 210 to 104 keeps it below reach (105) and
selected highlighted route (215). Ten distinct overlapping tiles were
verified; selected green first-turn and yellow later-route sprites retained.
The authoritative rendered UI already separates immediate legal border from
planned-route dot, and switches routes on unit selection: added a browser
regression ensuring previous routes cannot mask another unit's legal tiles.
No pathfinding, action, RNG, or gameplay logic changed. This presentation
source change affects the generated rules hash; do not replace active rooms.


## Immediate terminal resolution and clearer orders

A synthetic city-supply regression now ends the game during the same
half-turn that the final opposing army disbands. Both players see the same
winner, the final board and own survivors remain available, both legal-action
lists are empty, and compact replay reproduces the terminal result. The older
match required a player with no armies to take another turn. A distinct draw
result likewise prevents an ongoing-game ambiguity after mutual collapse.

The authoritative rendered client now exposes the match outcome and final will
to fight, keeps the final board visible, and disables orders when complete.
A smaller battle badge preserves the army artwork; an inspection label
identifies the unit and battle status. A real rendered synthetic Sack action
on a visible town verifies a partial 7,500 → 1,500 supply-store change without
falsely calling the settlement fully sacked. The rule for depletion is
unchanged. An unresolved order is never resent automatically; the client offers
reconnect guidance to verify its authoritative result.

No rule changes to resource generation, fire spread, army sprites or Sack
effects. As with all changes to the rule bundle, use a fresh room rather than
changing existing match rules.

## Route feedback and projection latency

Route-only actions (move/plan/queue/clear) change the private planned route,
not positions or movement budgets. Reuse prior legal choices only for those
commands, rebuild clear-route availability, and invalidate on every other
mutation. Fresh enumeration and cached views are identical in deterministic
mixed-action replay; the server remains the only authority on accepted orders.

Two real local Chromium clients on a tiny map: route confirmations fell from
483–698 ms to 22–40 ms in one six-click timing run. With an additional 400 ms
outbound delay they fell from 718–940 ms to 423–447 ms. A visible pending
target appears immediately without claiming a route; authoritative first-turn
green and later-turn yellow segments derive from the known-terrain planner.
The rendered regression additionally verifies stale rejection, reconnect,
retained map nodes and private view separation. End-turn calculation remains
a separate cost. These are local measurements, not a hosted latency guarantee.
