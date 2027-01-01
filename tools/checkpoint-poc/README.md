# Offline full-checkpoint feasibility proof

**Not production code. Do not import this codec into a Worker or accept checkpoint data from clients.** This is a Node 24 / local SQLite experiment against `35218a8c7c2df387138e06c89bd2b953f31a2ad0`, rule bundle `358abf5c24b1c03645d1b2d688b3212b7ee5ce01a576d5b4e655f0962f6aaf7b`. Existing production replay/room code is unchanged.

Run from repository root:

```sh
node tools/checkpoint-poc/build.cjs /tmp/generals-full-checkpoint.mjs
node tools/checkpoint-poc/workload.mjs /tmp/generals-full-checkpoint.mjs tiny small
```

The builder instruments a **separate generated module**, with no eval/Function construction. To test feasibility, it captures a graph of mutable rule roots, terrain, weather, RNG, army/battle/fire entities, visibility, pathfinding objects, entity IDs and event-handler registries. Object references, supported prototypes, undefined and nonfinite numbers are preserved. The codec records references to already loaded functions, never executable source. Unknown functions/prototypes reject. The runtime is initialized fresh before graph restoration. The graph format is experimental and has no externally callable endpoint.

The SQLite proof writes the chronological event log and compressed checkpoint in one transaction; verifies format version, rule hash, seed/options, sequence, prefix SHA-256 and compressed blob SHA-256 on restart; checks the rule/visibility digest before applying any later accepted commands; and independently compares the snapshot and **both complete player views incl. fresh legal actions** to the uninterrupted match and full chronological replay. Closing/reopening SQLite simulates a cold store and match eviction, not an actual deployed Durable Object. A corrupted blob and wrong rules hash each cause a complete chronological fallback, which must produce identical views. Temporary SQLite files are removed.

## Results (local Node 24, synthetic data only)

Four cases: seed 7 Mongols/Romans fog/fire/city supply (180 commands each Tiny and Small); seed 314 Aztecs/Carthage advanced victory/fire/city supply (40 Tiny and 79 Small commands; natural winners). **479 accepted commands; 16 checkpoint comparisons; four corrupted-blob and four wrong-rule-hash fallbacks.** All assertions passed. Suffix comparisons included 60 accepted commands. Measurements include overlapping local experiment work; these small samples are directional, not an SLA or hosted CPU estimate.

| Map | Raw maximum | gzip range | Write+gzip p95 | Cold restore+views p95 | Full replay p95 (excluding projection) |
|---|---:|---:|---:|---:|---:|
| Tiny (8 samples) | 1,812,118 B | 81,495–113,746 B | 254 ms | 968 ms | 5,661 ms |
| Small (8 samples) | 4,371,146 B | 174,958–229,664 B | 688 ms | 1,752 ms | 6,139 ms |

At seed 7's 180-command checkpoint: Tiny restored in 199 ms plus 148 ms projection vs 3,727 ms chronological replay. Small restored in 687 ms plus 723 ms projection vs 6,139 ms chronological replay. These comparisons are deliberately against original chronology, not a claim about existing compact-turn replay improvement. Compressed rows fit this experiment; raw Small exceeds typical 2 MiB row limits. Compression and write overhead are not free, and actual hosted quotas and latency remain unmeasured here. Checkpoint frequency must be chosen to bound suffix replay without paying this cost for every ordinary move.

## What this does not prove

The generic graph codec is intentionally a throwaway feasibility instrument. It identifies loaded functions using source fingerprints; different closures can share the same source text while capturing different values, and callback object identity and hidden lexical variables are not fully represented. Same-build tests and digest comparisons do not prove that every latent rule state is captured, or that a new build can interpret old state. Graph fields include transient caches and presentation scaffolding, which bloat the checkpoint. No future proof of arbitrary match states, cross-version migration, adversarial input, actual workerd eviction, Cloudflare storage/runtime or quota eligibility is claimed. Keep the existing compact/full chronology as production fallback and retain original events unconditionally.

## Production next step (separate approval/implementation)

Define an explicit versioned domain-state schema, with deterministic entity IDs, coordinates, counters, flags, RNG and rules version; use stable, auditable restoration constructors and handler IDs instead of function fingerprints. Isolate derived graph/UI caches and rebuild them without changing RNG or rule order. Audit all mutable rule globals and battle/retreat/fire/visibility state. Validate on seeded workloads in actual local workerd with SQLite, abrupt eviction, stale/corrupt/missing checkpoint, multiple rooms, authorization boundaries, terminal and edge cases. Measure compressed size, storage rows, CPU and reconnect latency vs existing compact replay, and prove full chronological fallback remains intact before considering a private hosted trial. No existing room schema or hosted resources change in this branch.
