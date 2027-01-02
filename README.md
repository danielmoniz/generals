# Generals

Two-player turn-based strategy. The restored game preserves the original
artwork and gameplay, uses a server-authoritative multiplayer browser client,
and leaves the legacy Crafty/jQuery game runnable.

## Play the restored game locally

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

The original sprites and familiar controls now use each player's private
projection; the server alone resolves the full game. Fit zoom shows the map
where space permits, with independent map scrolling at readable tile sizes.
`/play` is a local diagnostic client. See [room setup](prototype/room/README.md).

A temporary, owner-only Cloudflare preview has been used successfully for
Medium-map play. It is not a permanent or public service. Large maps and
the latest restoration have local/CI evidence; hosted CPU, network latency
and capacity remain bounded test questions. See the
[release checklist](docs/restoration-release-checklist.md) for the current
hosting gate, evidence and rollback procedure.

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
python tools/route-feedback-probe.py
python tools/responsive-browser-probe.py
python tools/rendered-large-wire-probe.py
python tools/browser-sync-probe.py --seed 42 --turns 24 --stress --relay-delay-ms 150
```

These use independently connected real browsers. CI runs rule, room and
rendered-browser tests on rescue branches, pull requests and the default
branch without cloud credentials. The old peer stress diagnostic intentionally
examines shared state; agents should use their separate player views.

## Legacy baseline

`npm start` from the root starts the original game at http://localhost:5000.
Choose **Start local hotseat game**, or use independent browser profiles with
different lobby names and invite the other player. The old peer relay trusts
its players; it is not a secure multiplayer service. Unfinished Siege and
incomplete factions remain disabled.

## Restoration status

- Original rules, seeded replay and private WebSocket/SQLite rooms; the old
  trusting peer relay remains unsuitable for secure online play.
- Original sprite-based UI, setup/invitations, route planning and queueing,
  turn flow, reconnect, and natural victory tested.
- Fog-safe known-state route previews, movement ranges, immediate pending
  action feedback, responsive map fit, and visible weather.
- Credential rotation/revocation/expiry, bounded rooms and events, exact
  checkpoint/replay fallback, and lossless Large-map wire packing tested.
- Private owner-only preview; no production or unrestricted hosting claim.
  Siege and broader UI/UX polish remain separate.

[Current release checklist](docs/restoration-release-checklist.md) ·
[Movement restoration](docs/restoration-movement-ux.md) ·
[Technical history](docs/rescue-evidence.md)
