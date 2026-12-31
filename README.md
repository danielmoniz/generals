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

1. Restore the baseline with Siege disabled; prove hotseat and two-browser startup.
2. Reproduce desynchronization using real seeded tests of no fire, fire spread,
   action order, movement and a completed match. Repair only reproducible defects.
3. Prove a separate, validated, authenticated room protocol with persisted state,
   reconnect and player-specific views before changing the game transport.
4. Improve game setup and UI, isolate and revisit Siege, and ultimately expose
   an agent/headless decision interface without hidden opponent information.

Do not merge into master or deploy based on the local smoke tests. See
[rescue evidence](docs/rescue-evidence.md).
