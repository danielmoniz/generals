# Longer private matches: bounded 500-event candidate

The owner's real Large match hit the original private prototype's arbitrary
180 accepted-event gate. That is our explicit per-room guard, not a Cloudflare
protocol limit or a sign of unwanted duplicate events. A move, replacement or
queued route, clear route, unit action or End Turn consumes one sequence number
when the server validates and persists it. Local selection and preview rendering
do not send actions. Rejected, malformed, stale or competing duplicate commands
consume rate budget but not sequence/event capacity.

Proposed change: permit **exactly 500** accepted events, with explicit
`GENERALS_MAX_EVENTS=500`, only on the existing owner-only persistent custom
host `https://generals.danielmoniz.com` when all existing signed Access and
exact-host configuration constraints pass. The 180 binding is still valid, the
original canary stays at 180, and ordinary hosted policy stays capped at 200.
No increased socket/action/room rates, two-room limit, one-hour room/role TTLs,
frame size or checkpoint limits. No changes to the game rules, room schema,
sequence, tokens, private views, or authoritative event persistence. No paid
resources or deployment by this patch. Rules hash is unchanged:
`38019d4f043f6ce59f42c5480559562752d1321ced5debaeaa6663cb12567b69`.

## Why preserve the journal

Every accepted command is retained. The optional compact completed-turn index
and latest domain-state checkpoint accelerate recoveries but cannot replace
the journal. On reload, `loadPersistedRuntime` validates contiguous sequence
1…N, including a full prefix digest; domain import expects `throughSeq` equal
to prefix length. Deleting rows would break sequence and fallback semantics.

The 500-event input maximum is 500 × 4096 bytes (1.95 MiB) for accepted command
JSON, plus at most 2 MiB compact index + 768 KiB domain checkpoint, <4.71 MiB
payload per room excluding SQLite overhead, metadata and tombstones. Actual
command payloads are far smaller. For indefinitely longer matches, a separate
versioned, atomic snapshot + suffix recovery design must decouple absolute
sequence from retained journal length, and bound growing `turn_actions` and
`battle_reports` history. Do not prune by deleting old rows or raise limits
without measurement. 500 is a finite, practical guardrail, not unlimited play.
At 500 the current safety gate still rejects all new actions (even End Turn),
but viewing and reconnection remain available until normal TTL/room expiry.

## Measured local Workerd evidence

Schema and rules unchanged. Two complete, representative seeded Large matches
used varied re-plans before intended routes (three alternative submitted legal
routes per final move). Both achieved natural victories, not synthetic sequence
injection, with common real turn outcomes, exact independent role views and
intentional hibernation/reconnect/checkpoint recovery:

| Seed / game | Accepted events | Move plans | Unit actions | Half-turns | Max private wire | Max packed domain checkpoint |
|---|---:|---:|---:|---:|---:|---:|
| 42 Black Forest, Mongols/Romans | 246 | 219 | 14 | 13 | 134,731 B | 358,939 B |
| 7 Test, Aztecs/Romans | 305 | 284 | 5 | 16 | 108,584 B | 291,075 B |

Without the extra revisions, seed 42 had finished in 82 accepted events. Seed 7
long-match movement p95 was 59–62 ms; End Turn p95 448–509 ms. On seed 42 long match
movement p95 93 ms; End Turn p95 669 ms. Deliberately corrupt derived checkpoint
recovery took 2.6–3.7 s, not routine wake latency. These are local timings,
not promises about the Cloudflare service or all possible game strategies.

The stricter signed-host migration regression starts a deterministic dynamic
Large room in Miniflare/Workerd, through the real signed owner + role token
WebSocket endpoint. 180 cap rejects a further legal action; restart the same
SQL room with the 500 binding, preserve IDs/tokens/exact original expiry and
all 1…180 events, accept action 181, then reach hard cap 500. Defensive routes
with deliberate real re-plans exercise 434 move plans, 33 clear-route commands,
and 33 real End Turns. Exact per-side projections are compared to the local
engine on every accepted action. Two socket hibernations, stale/rejected request
and both corrupt domain and compact replay fallbacks are tested; no deletion
or schema migration. Viewing and reconnection at 500 succeed, even when rolling
configuration back to 180 (new actions remain blocked on rollback). Expired
local room metadata is denied. The local test resets rate-counter windows in
its closed disposable database between batches to simulate elapsed minutes;
it does not change or bypass the hosted 120/role/minute rate policy.

| Local stress measurement | At seq 180 | At seq 500 |
|---|---:|---:|
| Full command JSON payload | 10,662 B | 29,634 B |
| Compact index | 2,147 B | 5,926 B |
| Turn actions / battle reports (defensive-route stress) | 2 B / 2 B | 2 B / 2 B |
| Latest packed domain checkpoint | 347,078 B | 347,027 B |
| Allocated SQLite file (pages × page size) | 417,792 B | 765,952 B |

Max private frame 124,180 B (cap 262,144). Valid cold reconnect at 500 was
0.885–1.133 s, wake samples 0.607–1.242 s. Movement/clear p95 78–84 ms and End Turn
p95 418–577 ms over two runs. Rare full replay after corrupted compact index at seq 450 took
6.70–9.98 s locally; corrupt domain only at seq 270 took 3.65–3.66 s. These failure paths
are not normal wake times. In a natural active-battle seed 7 match, the
largest turn-action and battle-report JSON measurements were 275 B and
1,831 B respectively; the 500-event defensive stress does not exercise
those histories. Local process CPU and memory readings were not
available; no claim about hosted CPU quotas, duration or performance.

Reproduce after installing dependencies and building assets:

```sh
npm ci && npm ci --prefix prototype/room
npm run headless:build && node prototype/room/build-assets.cjs
GENERALS_LONG_MATCH=1 node --test prototype/room/long-match.test.mjs
node prototype/room/scale-large-gate.mjs large42 --long-match
node prototype/room/scale-large-gate.mjs large7 --long-match
```

## Before a reviewed deployment

Keep exact existing Worker/namespace, signed owner policy, token and room TTL
unchanged, and preserve rollback version and binding. Same rules, same storage:
active nonexpired rooms can reconnect/continue; a rollback to the 180 cap is
read-only for longer rooms until expiry or a return to the reviewed longer
candidate. Deployment can interrupt sockets; reconnect rather than create or
reset an active room. No need to prolong/revive already expired rooms.

Cloudflare documents 1 GB per Free SQLite DO, 5 GB account storage, 30 s default
per-invocation active CPU and daily quotas on DO requests, duration, SQL reads
and writes. The longer cap bounds command/event storage but does not guarantee
free-plan headroom or hosted recovery time. Confirm current account usage,
actual private-host CPU/wall-duration/SQL rows/worker error metrics and browser
latency on a longer authenticated game before claiming stable hosted behavior.
Free quotas can stop service if exhausted. Do not broaden access or enable paid
features to solve this private test.

Official references: [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/),
[pricing and Free quotas](https://developers.cloudflare.com/durable-objects/platform/pricing/).
