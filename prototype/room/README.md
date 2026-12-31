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
privately to the second player. Don't put tokens in a URL or post them publicly.
Reconnect using the same room/token while the local runtime is running.
The temporary local harness removes its DB on exit; the isolated persistence
tests explicitly recreate the runtime using the same DB.

- Left click terrain/units to inspect, right click to plan, Shift+right click
  to append, right click the current location to clear. Touch and keyboard
  navigation can use explicit action buttons. The server validates every order.
- `/play` is the simple diagnostic client. Both UIs see only the authenticated
  player's projection. Inactive players in fog get own units and remembered
  terrain, never current hidden enemies.
- `POST /rooms` requires the server setup key; options are validated by the
  original runtime. Created room tokens are hashed in SQLite; registry quotas,
  seed/options, rules-build hash and ordered accepted commands persist.
  Stale/replayed or malformed commands, wrong-turn/role, cross-room access and
  incompatible rules versions are rejected. No client supplies a seed or
  complete world state for an authoritative match.
- Reconnecting uses the exact seed and accepted action log. The host keeps
  only filtered views in its revision cache; diagnostic full-world trace
  retention is disabled. Old rule versions cannot silently reinterpret a game.

## Verification

From the repo root after installing Python Playwright and Chromium:

```sh
python tools/rendered-browser-probe.py --fire both
python tools/rendered-browser-probe.py --planning
python tools/rendered-browser-probe.py --dynamic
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

The former toy feasibility proof remains separately in `worker.mjs` /
`room.test.mjs`. Generated runtime and visual modules are built from original
source and assets automatically, not committed duplicate artwork.

## Boundaries

The authoritative UI reproduces core original artwork and commands, not every
legacy overlay or pixel of the Crafty DOM. Incomplete map locations (Northern
Ontario, Idaho), incomplete factions and Siege are not offered. Larger-map
tests are still bounded. Dynamic rooms have a capped registry but lack expiry,
revocation, account identity and abuse-rate controls; the 500-event prototype
limit is not a production capacity claim.

See the [private hosted canary checklist](../../docs/hosted-canary.md).
No account or hosted resources have been created.
