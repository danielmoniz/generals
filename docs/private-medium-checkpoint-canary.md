# Private Medium map extension

This changes only the maximum permitted map size in the existing narrowly
gated checkpoint canary. `GENERALS_MAX_MAP_SIZE=medium` permits Tiny, Small
and Medium (627 tiles); `small` and `tiny` remain valid lower caps. Miniature
and Large remain denied. Without the exact owner-only opt-in, Medium and Small
remain denied. No gameplay or checkpoint rules change; the existing rules
hash is preserved.

Use the deployment and rollback procedure in
[Private Tiny/Small checkpoint canary](private-small-checkpoint-canary.md),
changing only the map maximum to `medium` and the approved test scope to one
Medium match. Keep two rooms, 180 accepted events, 256 KiB private frames,
768 KiB derived snapshot, 1h room/capability TTL and owner-approved new-match
cutoff, existing rate limits, exact Access policy and free-plan constraints.

The local emulator can verify frame size, private observations, checkpoint
persistence, actual hibernation/restart, and fallback. It cannot prove hosted
CPU allowance, WAN latency or a general Free usage guarantee. Stop on
repeated errors, state/privacy divergence, persistent delays or quota pressure.
Large remains a local diagnostic only.
