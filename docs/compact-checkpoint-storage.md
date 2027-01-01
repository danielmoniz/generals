# Packed checkpoint storage experiment

Separate candidate, no hosting or map-limit change. The 768 KiB persisted
state limit remains. The game rules hash and canonical checkpoint format
remain unchanged. The SQLite storage record uses version 2: ordered object
property names are interned into a shape table, preserving every key and value,
including canonical packed undefined/sparse-array tags. This avoids expensive
general compression and does not infer or discard static seeded fields.

The reader accepts the prior raw v1 storage row and new v2 shape record. A
bounded decoder rejects reserved keys, duplicate/invalid shapes, deep or
expanded data, and unsupported versions. The outer byte limit and stored
record/prefix/compact digests, engine state/action digests and exact sequence
checks are unchanged. Failed encoding or decoding leaves the chronological log
authoritative. Previous code can roll back by ignoring v2 and replaying
compact/full chronology; no room migration required.

## Identical local Workerd trajectories

See the baseline branch `bench/map-scale-validation-2027-01-02`. Run
`node prototype/headless/build.cjs && node prototype/room/build-assets.cjs`,
then `node prototype/room/scale-validation.mjs large42` and `small42`.
Both variants use two actual private roles, same seed and strategy, same 180
event/frame caps, true hibernation, independent engine checks and recovery.
Packed version additionally compares exact canonical JSON every boundary.
No WAN, hosted CPU measurement or public deployment. Timings are noisy local
wall-clock samples, not free allowance guarantees.

| Metric | Small 42 raw → packed | Large 42 raw → packed |
|---|---:|---:|
| Accepted events / half-turns | 49 / 8 (same) | 82 / 13 (same) |
| Max canonical / packed bytes | 440,322 → 176,803 | 913,249 → 358,938 |
| Max actual persisted bytes | 436,928 → 175,075 | skipped → 356,821 |
| Max private frame bytes | 108,728 (same) | 218,100 (same) |
| Local encode p50 / p95 | 21.75 / 33.92 ms | 49.73 / 64.27 ms |
| Local decode p50 / p95 | 14.49 / 29.04 ms | 28.82 / 52.39 ms |
| End-turn ACK p50 / p95 | 238 / 351 → 155 / 346 ms | 275 / 508 → 351 / 456 ms |
| True hibernation ACK | 540 → 600 ms (n=1) | 2.06–2.22 s → 1.07 s (n=2) |

Large Black Forest originally skipped every oversized state row and replayed
compact history. With packed rows, valid cold reconnects were ~0.70–0.99 s,
rather than ~2.77–3.09 s. Intentional corruption fallback still takes ~3.44 s.
The updated Large scenario achieved the same natural victory, exact private
frames and route predictions, plus 5 exact restore checks. Small maintains the
same results and bridge checkpoint coverage.

This makes Large checkpoint storage technically credible without raising caps.
It does not establish enough frame headroom or hosted CPU allowance across all
Large map seeds. Do not enable Large host access based solely on this test.
