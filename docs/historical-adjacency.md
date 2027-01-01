# Restore movement-only enemy-adjacent turn stops

Candidate only; do not deploy over active rooms. The January 2015 implementation
[`unit.js` stop points](https://github.com/danielmoniz/generals/blob/420f12b721d4d00f7d53b81160152e14b416a18e/public/src/components/unit.js#L730-L782)
and [movement loop](https://github.com/danielmoniz/generals/blob/420f12b721d4d00f7d53b81160152e14b416a18e/public/src/components/unit.js#L835-L860)
both enforced adjacency. The final 2017 code used occupied tiles in the active
helper and retained the unfinished partial stop-point helper. The rescue
baseline `af019ea4` deliberately followed that final version.

- Four cardinal neighbors of an unengaged enemy army end movement for the
  turn, excluding friendly-occupied cells. A visible directly targeted enemy,
  an already engaged enemy, and starting beside an enemy exempt that enemy's
  perimeter, not other enemy rings. Occupied enemy cells still stop movement
  and initiate/join combat. A newly queued attack does not yet engage the army
  during that movement phase: the original `StartBattles` phase runs after
  queued moves. An ally already fighting in the earlier phase does remove
  the enemy perimeter for subsequent movement. No combat-phase reordering.
- During planning, only visible enemies contribute. Execution considers actual
  opponents (direct-target exemption only for enemies known before movement).
  A player may discover an unseen enemy by approaching; private planned routes
  must not reveal unseen enemy locations. The historical dual-target union
  (final destination and reachable end-of-turn tile) is retained; both legacy
  coloring and authoritative UI use the same turn segmentation helper.
- City supply keeps the pre-existing side-scoped stop helper. No change to
  combat bonuses, retreat barriers, supply, fire, siege policy or map setup.
- Checkpoint and room rules hashes change automatically with game source;
  incompatible rooms/checkpoints are rejected instead of silently replayed with
  changed rules. Use a fresh test room only after separate authorization.

## Regression

Seed 42, Tiny, fire and fog disabled: advance cavalry to (7,1), plan (12,2),
then queue (11,2). In the pinned late-master rules both waypoints are on
turn one and execution reaches (11,2); this restoration reaches (12,2) on
turn one, then (11,2) on turn two. Directly selecting the visible enemy at
(13,2) still reaches it and resolves the encounter during the half-turn.

Run `npm test`, `npm run test:headless`, `npm test --prefix prototype/room`,
and the two-browser `python3 tools/adjacency-browser-probe.py` after building
headless and visual assets. Unit cases cover overlap, cardinal neighbors,
exceptions, bounds, hidden preview and supply isolation. Headless cases
exercise actual commands, route projection, exact executed endpoints, bad
inputs and full/compact/domain replay equivalence. A combined battle fixture
also verifies a same-phase new attack stops the passing unit at (12,2), and
a second fixture with an established battle at (7,4) lets a non-adjacent
independent unit queue (7,3) → (8,3) and reach (8,3) in one turn.
