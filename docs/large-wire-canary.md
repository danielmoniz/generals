# Large private wire packing candidate
No deployed change. Larger maps require explicit `GENERALS_WIRE_PACKING=1`
in addition to the existing exact private canary restrictions. The frame cap,
event limit, storage cap, TTLs, access controls and game rules hash are not
changed. Tiny/Small/Medium keep raw JSON; Large sends `wire:1` with lossless
shape-indexed terrain tiles. Both shipped browser clients decode before
displaying or planning. The strict decoder validates version, dimensions,
shape indices, key safety and cell value bounds. The encoder checks its
output before persistence. No observation field, hidden-state exclusion,
state sequence, request receipt or action is modified. No compression of
untrusted client input or new service dependencies. Roll back only after
Large rooms naturally expire; older clients may not decode this wire format.

Four bounded raw Large Workerd runs covered 431 commands, 71 half-turns,
23 exact restores, 12 hibernations and a natural victory. Raw frame peak
248,153 B (94.7% of 262,144) left too little headroom. Same Black Forest
seed42, no fog, packed frame peak 129,148 B (49.3% of cap), 107 commands,
18 half-turns and six exact restore checks. Canonical checkpoint peak
921,221 B, packed persisted peak 360,464 B. The signed local Access path
also ran 55 Large commands and 22 old Tiny commands with exact observations,
hibernation and corrupted-checkpoint fallback. These are local results,
not a hosted CPU or latency guarantee. Keep existing private test limits
and require real browser validation and green CI before enabling Large.
