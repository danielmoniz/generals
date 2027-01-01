# Local map-scale validation (rules hash 010501e2…)

Run `node prototype/headless/build.cjs && node prototype/room/build-assets.cjs`, then
`node prototype/room/scale-validation.mjs` (Small and three Medium seeds).
Run the separate `large42` and `large7` arguments for bounded Large diagnostics.
The script uses local Workerd, two private WebSocket roles, 180 accepted events,
256 KiB private frame cap and the existing 768 KiB derived state cap. It
cross-checks every private frame against independent actual simulation, route
predictions against authoritative colors, natural victory or bounded stop,
actual hibernation, restart, and corrupted-checkpoint fallback. It never
deploys, contacts a hosted room or changes hosted policy.

| Case | Events / half-turns | Outcome | Largest private frame | Largest canonical snapshot |
|---|---:|---|---:|---:|
| Small 42 Black Forest | 49 / 8 | win | 108,728 | 440,322 |
| Medium 7 Open terrain | 97 / 18 | win | 148,855 | 592,252 |
| Medium 2026 Black Forest | 62 / 10 | win | 153,785 | 637,208 |
| Medium 42 Black Forest | 102 / 18 | bounded | 160,985 | 692,447 |
| Large 42 Black Forest | 82 / 13 | win | 218,100 | 913,249 |
| Large 7 Open terrain | 92 / 16 | win | 192,280 | 744,758 |

Medium all tested sizes fit the existing caps; real local Workerd cold first
frame p95 2.93 seconds (includes deliberate corruption fallback); true
hibernation ACK p95 1.72 seconds (8 samples). Pure local route prediction
p95 0.47–1.29 ms. Large Black Forest snapshots deliberately exceed the cap
and fall back to compact replay: cold first frame up to 3.09 seconds and
wake ACK up to 2.22 seconds. No observed state/projection divergence. Large
should remain unhosted until safe compact snapshots and frame headroom
are demonstrated across broader seeds. Local CPU/RSS process sampling was
unavailable in this environment; these are not hosted CPU, WAN or Free
usage guarantees. The higher local diagnostic action rate is solely to
avoid artificial waiting in automated runs; hosted limits are unchanged.
