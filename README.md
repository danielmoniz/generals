# Generals

A browser-based, two-player turn-based strategy game. This rescue branch preserves
the original Crafty/jQuery game while restoring a runnable, testable baseline.
**Development/local testing only**: the legacy multiplayer relay trusts clients'
state and usernames. Do not expose it publicly before the room/authentication work.

## Start

- Node.js 22 or 24, npm.
- `npm ci`
- `npm start` (defaults to http://localhost:5000; use `PORT` to override).
- Hotseat: click **Start local hotseat game**, choose options and **Start!**
- Multiplayer: open two different browser profiles/windows, choose different
  names, click the other name in the chat list, accept the invitation, then
  start the game. Siege is disabled intentionally until its behavior is verified.

## Baseline tests

`npm test` runs all the existing Mocha tests once. Legacy tests use the actual
weather RNG module and explicit exception matchers.

Optional real-browser deterministic integration tests (Python Playwright):

```sh
python -m pip install playwright
python -m playwright install chromium
python tools/browser-sync-probe.py --seed 42 --turns 8
python tools/browser-sync-probe.py --seed 42 --turns 14 --movement
python tools/browser-sync-probe.py --seed 42 --turns 24 --stress --relay-delay-ms 150
# Alternatively: CHROMIUM_PATH=/path/to/chromium python tools/browser-sync-probe.py
```

The probe launches a local server and two independent browser processes,
uses the original lobby, game simulation and Socket.IO messages, then compares
half-turn state, event order and RNG calls. The seeded test-only server wrapper
makes the original map creation and shared gameplay seed reproducible.
These comparisons are developer tests; they intentionally inspect common game
state, not a fair player-facing agent API.

## Player JSON interface (prototype)

`PlayerAPI.observe(side)` returns player-filtered JSON (terrain knowledge,
own units, visible opponents and legal atomic actions). `PlayerAPI.perform(side,
command)` accepts only a currently listed action on that player's turn.
It invokes the existing Game/Unit/Action code; no duplicate simulation. Move
choices are one-turn reachable positions; queued multi-turn paths and full
menu interaction are not yet exposed. The browser adapter is not a security
boundary while the legacy peer-relay game still has complete state locally.

`python tools/player-api-probe.py --seed 42` exercises the real online lobby,
two independent browsers and a complete observed-information playthrough.

## Room protocol feasibility

`cd prototype/room && npm ci && npm test` tests a local, separate Durable Object
prototype (no deployment or Cloudflare account). See the [room proof](prototype/room/README.md).

## Rescue plan

1. **Complete:** runnable baseline, disabled Siege, hotseat and two-browser startup.
2. **Regression verified:** multiple seeded no-fire/fire games, mixed action
   order, hidden-contact battles, weather and complete wins. Historical
   divergence remains open; no speculative rules change.
3. **Prototype verified:** original renderer-free rules, authenticated authoritative
   room, ordered replay restoration, and private player-specific views.
4. **Next:** migrate original graphics/setup to the authoritative protocol;
   test larger maps and all supported actions, security and lifecycle; privately
   test hosting before any deployment. Revisit Siege and broader UI afterward.

Do not merge into master or deploy based on the local smoke tests. See
[rescue evidence](docs/rescue-evidence.md).

## Renderer-free and authoritative play (local prototypes)

- `npm run test:headless` tests the original rules without a renderer; see [headless setup](prototype/headless/README.md).
- `npm run play:json -- --seed 42` starts a JSONL developer runner; add `--selfplay` for a complete observation-only match.
- `cd prototype/room && npm ci && npm test` verifies the local authoritative Workers/SQLite match.
- `npm start` from that room directory starts a loopback-only test server; open `/play` using the temporary role tokens it prints. See [room setup](prototype/room/README.md).

The legacy game and the authoritative diagnostic client remain separate. Neither is ready for public deployment.
