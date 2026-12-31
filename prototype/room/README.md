# Authoritative local Generals rooms

The original rules run in a SQLite-backed Durable Object in local Miniflare/workerd.
No Cloudflare account, deployment or cloud infrastructure is needed.

```sh
cd prototype/room
npm ci
npm test
npm start
```

The loopback-only server prints JSON with its URL, two temporary fixture player
tokens, and an ephemeral setup key (unless you supplied your own
`GENERALS_SETUP_SECRET`). Open **/game** for the original artwork and controls:
join room `local` with a different token in each browser, or use the setup
key to create a room with your chosen factions, size, location and rules.
The creator receives two scoped tokens exactly once; give White's token
privately to the second player. Copy Blue’s own connection details before
hiding the invitation; each tester needs the same room name and their own
token. Don't put tokens in a URL or post them publicly.
Reconnect using the same room/token while the local runtime is running.
The temporary local harness removes its DB on exit; the isolated persistence
tests explicitly recreate the runtime using the same DB.

- Left click terrain/units to inspect, right click to plan, Shift+right click
  to append, right click the current location to clear. Touch: select a unit, turn on Choose destination, tap a tile and press Move here.
  This preserves the selected army on occupied destination tiles. The server validates every order.
- `/play` is the simple diagnostic client. Both UIs see only the authenticated
  player's projection. Inactive players in fog get own units and remembered
  terrain, never current hidden enemies.
- `POST /rooms` requires the server setup key; options are validated by the
  original runtime. Created room tokens are hashed in SQLite; registry quotas,
  seed/options, rules-build hash and ordered accepted commands persist.
  Stale/replayed or malformed commands, wrong-turn/role, cross-room access and
  incompatible rules versions are rejected. No client supplies a seed or
  complete world state for an authoritative match.
- Use the collapsed Room administration panel with the setup key to rotate or
  revoke invitations, delete a dynamic room, or clean expired rooms. See
  [lifecycle policy](security-policy.md) for expiry, quotas and hosted defaults.
- Reconnecting uses the exact seed and accepted action log plus verified compact
  completed-turn checkpoints. If derived records are absent or invalid, the
  full ordered log is replayed and the index rebuilt. The host keeps
  only filtered views in its revision cache; diagnostic full-world trace
  retention is disabled. Old rule versions cannot silently reinterpret a game.

## Verification

From the repo root after installing Python Playwright and Chromium:

```sh
python tools/rendered-browser-probe.py --fire both
python tools/rendered-browser-probe.py --planning
python tools/rendered-browser-probe.py --dynamic
python tools/rendered-browser-probe.py --admin
python tools/rendered-map-load-probe.py
python tools/authoritative-browser-probe.py
```

Browser tests perform actual rendered UI actions and separate role connections,
including reconnect. Set `CHROMIUM_PATH` if needed. Room tests also cover
different factions, fog/terrain options, simultaneous same-role submissions,
SQLite restart, room creation limits and version guard. To opt into the
expensive 500-event local replay/load test:

```sh
GENERALS_QA_LOAD=1 node --test generals-room-qa.test.mjs
```

For wider-map load (slow; run separately from other workloads):

```sh
GENERALS_QA_MAP_LOAD=1 GENERALS_QA_MAP_CASE=small node --test generals-room-load.test.mjs
```

The former toy feasibility proof remains separately in `worker.mjs` /
`room.test.mjs`. Generated runtime and visual modules are built from original
source and assets automatically, not committed duplicate artwork.

## Boundaries

The authoritative UI reproduces core original artwork and commands, including
visible enemy movement, own retreat constraints and player-known supply reach.
Enemy sight ranges using hidden terrain are deliberately absent. Incomplete map locations (Northern
Ontario, Idaho), incomplete factions and Siege are not offered. Room and player capabilities expire; role tokens can be rotated or revoked.
There are persistent action and room limits. Account-level identity, edge
access and actual hosted idle behavior remain unverified. Larger map tests
are bounded; the initial hosted policy allows tiny maps only.

See the [private hosted canary checklist](../../docs/hosted-canary.md).
No account or hosted resources have been created.
