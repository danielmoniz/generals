# Generals, renderer-free

This developer prototype runs the original game rules without a browser. It
does not implement a parallel simulation. The build extracts the original
vendored Crafty 0.6.2 entity/event core and combines it with the same classic
game scripts, map generator, factions, pathfinder, random sequence, game
scenes and shared PlayerAPI used by the browser. A narrow presentation adapter
stands in for DOM, sprites, input and decorative graphics. Every match owns
its own closure and RNG; there is no runtime eval or Node VM in the generated
module.

```sh
node prototype/headless/build.cjs
node --test prototype/headless/engine.test.mjs
node prototype/headless/cli.mjs --seed 42
```

The CLI accepts one JSON request per line and emits one JSON reply per line:

```json
{"op":"observe","side":0}
{"op":"perform","side":0,"command":{"kind":"endTurn"}}
{"op":"observe","side":1}
```

Inspect `view.actions` for legal commands and send exactly one of those
commands in a perform request. The capabilities also advertise the legacy
long-distance planning controls: `planMove` and `queueMove` carry a
`unitId` and `target:{x,y}` (same structure as `move`); the original
path solver validates the submitted target against its player's knowledge,
rather than enumerating every map destination. `canQueue` requires an
existing path. Use the explicit `clearMove` action to remove a plan. The
separate `capabilities.surrender` flag permits `{kind:"surrender"}`
for either authenticated side, including while waiting for a turn.
The result returns only the specified side's
observation. Inactive sides receive own state and last-known terrain, not
current enemies in fog. This CLI is for local developers; its caller chooses
the side and it is not a network/authentication boundary. Only a trusted room
host should access the engine's internal replay log or diagnostic snapshot.

Run a simple observation-only strategy on both sides:

```sh
node prototype/headless/cli.mjs --seed 42 --selfplay
node prototype/headless/cli.mjs --seed 42 --options '{"fire":false}' --selfplay
```

The build is deterministic; `generated.mjs` is generated from source, not
maintained as a second rules implementation. Run the build after changing
the original code. The exported factory is `createMatch(seed, options)`.
Use `restoreMatch(seed, options, acceptedCommandLog)` to replay exactly.
Room hosts can pass `{recordTrace:false}` as the third factory or fourth
restore argument to avoid retaining diagnostic snapshots each half-turn.
Only an authorized server should store/use the full ordered command log.

## Evidence and limitations

- Seed 42: renderer-free matches with and without fire matched all **17 / 15**
  normalized half-turn checkpoints from actual independent browser runs.
  Both ended in natural victory for side 1. The immutable snapshot includes rule RNG,
  terrain, actual supplies, positions, movement queues, action history,
  battle membership, weather, will and winner; it is not
  a proof of complete serialized-state parity.
- Deterministic replay and replay continuation matched independently driven
  matches; no-fire and fire matches can coexist without state cross-talk.
- Self-play with fire completed the seed-42 match in about six seconds locally
  (43 accepted commands). Seeds 17 and 43, a seed-314 Aztec/Carthage match and
  city-based-supply setting also reached natural victory. These are
  demonstrations, not exhaustive balance tests.
- Verify fresh browser traces using the existing browser probe and parity
  runner (Python Playwright and Chromium required):

```sh
python tools/browser-sync-probe.py --seed 42 --turns 14 --movement --output /tmp/generals-browser
node prototype/headless/parity.mjs /tmp/generals-browser
```

- The static ESM introduces a small checked list of legacy implicit global
  names local to each match, adapts classic-script aliases, and installs the
  existing stateless String.format helper. New original code paths may expose
  other implicit globals, presentation methods, or differences; explicit
  errors are preferable to silently simulating a different game. In particular
  arbitrary map sizes/options, complex action sequences, obscure legacy
  features and long-match performance need broader testing.
- Siege and incomplete factions are unavailable. The renderer-free adapter
  retains the original turn/event order and display bookkeeping while omitting
  decorative retreat markers; it does not prove visual UI parity.
- The room/transport layer must validate authentication, sequencing and
  persistence separately. Replay-from-start is simple and deterministic but
  growing logs need measured CPU/storage bounds before any public service.

### Multi-turn planning parity

```sh
python tools/browser-planning-probe.py --output /tmp/generals-planning.json
node prototype/headless/planning-parity.mjs /tmp/generals-planning.json
```

The browser probe uses actual board right-click, Shift-right-click, clear,
Done and surrender controls in two independent legacy clients. The replay
compares the initial filtered view, each planned path and all normalized
half-turn checkpoints with the same commands through the shared engine.
Map height, roads (including the original scene's sprite choice), names and
faction identities are public geography; hidden dynamic terrain fields stay
last known, and opponent paths/supply remain private.
