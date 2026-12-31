# Generals

Two-player turn-based strategy. The rescue branch preserves the original game
rules and artwork, adds a server-authoritative multiplayer browser prototype,
and leaves the legacy Crafty/jQuery game runnable.

## Play the authoritative prototype locally

Node.js 22 or 24. From the repository:

```sh
npm ci
cd prototype/room
npm ci
npm start
```

Open **http://127.0.0.1:5085/game** in two independent browser profiles. The local
server prints a room named `local` and two temporary player tokens; enter a
different one in each browser. Alternatively, use the printed setup key to
create a private room with chosen factions, map and options, then share its
second player’s invitation privately. Copy your own connection details before
hiding the invitation or refreshing the page. Select units and inspect terrain with left
click; right click to plan, Shift+right click to queue; or select Choose destination and tap the tile, then Move here. End Turn sends server-validated orders. Rejoin with
the same room/token to resume.

The original sprites and familiar controls now use the authoritative private
projection, not the complete simulation. `/play` remains a plain diagnostic
client. See [room setup](prototype/room/README.md).

**Local development only.** Neither the legacy peer relay nor the new private
prototype is ready for a public service. See the [canary checklist](docs/hosted-canary.md).

## Tests and fast game-design loop

From the repository root:

```sh
npm test
npm run test:headless
npm run play:json -- --seed 42 --selfplay
```

The JSONL runner is an alternative interface to the same original rules,
not a second simulation. See [headless setup](prototype/headless/README.md).
For the real Workers/SQLite protocol tests:

```sh
cd prototype/room
npm ci
npm test
```

Optional browser tests (Python Playwright and Chromium; set `CHROMIUM_PATH` if needed):

```sh
python tools/rendered-browser-probe.py --fire both
python tools/rendered-browser-probe.py --planning
python tools/rendered-browser-probe.py --dynamic
python tools/browser-sync-probe.py --seed 42 --turns 24 --stress --relay-delay-ms 150
```

These use independently connected real browsers. The rescue branch CI
runs the rules, room and rendered-browser tests without cloud credentials. The old peer stress diagnostic
intentionally examines shared state; agents should use their separate player views.

## Legacy baseline

`npm start` from the root starts the original game at http://localhost:5000.
Choose **Start local hotseat game**, or use independent browser profiles with
different lobby names and invite the other player. The old peer relay trusts
its players; it is not a secure multiplayer service. Unfinished Siege and
incomplete factions remain disabled.

## Rescue status

- Runnable original game and **125 legacy tests**.
- Seeded fire/no-fire, actual blind-contact battles, weather, delayed relays
  and complete matches tested; historical desynchronization is not reproduced.
- Original renderer-free rules, exact replay, player-specific JSON and private
  authoritative WebSocket/SQLite rooms tested.
- Original sprite-based browser UI, setup/invitations, planning/queue/clear,
  turn flow, reconnect, and natural victory tested.
- Private room credential rotation/revocation/expiry, lifecycle quotas, exact
  compact replay with fallback, and visible-only original art overlays.
- Next: approved private hosted canary on tiny maps, actual edge access and
  idle hibernation verification. Siege and broader polish remain separate.

[Technical evidence](docs/rescue-evidence.md)
