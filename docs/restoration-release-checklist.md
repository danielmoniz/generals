# Restoration release checklist

## What is verified

- Medium play on the restricted Cloudflare preview has been confirmed by the owner.
  That was an earlier build, not proof of the latest revision or its hosted performance.
- The [Large wire candidate](large-wire-canary.md) passed bounded local
  Workerd matches, true hibernation, exact restores, two private observations and
  browser decoding. Packing left substantial frame headroom without raising
  the network or storage cap.
- The [movement/input restoration](restoration-movement-ux.md) corrects shared
  known-state reachability, restores queued routes and pending action feedback,
  and adds map fit. The restoration baseline
  [9b1cc11](https://github.com/danielmoniz/generals/commit/9b1cc11b019d250bc69c916125ecb65706c2e8b5)
  passed [all three CI jobs](https://github.com/danielmoniz/generals/actions/runs/53239752521)
  (Node 22/24 rules and room tests, plus rendered browsers). Its rule hash is
  `3900c9d1f33cedf167d8c09b0c1b7889e27f03b03a478aa52ef090f9de615019`.
- The final information parity pass restores actual own-army ratings and mood,
  road/supply route and known population information, and an active battle
  report for participating sides. Invisible opponent detail is withheld;
  the original one-point retreat bonus is already covered by the shared
  movement planner (zero remaining movement is still prohibited).
  Re-run the same release gate for this newer rules hash before opening rooms.
- No hosted CPU or latency guarantee, unrestricted Large support, security
  certification or broad public readiness follows from local/CI evidence.
  The older canary documents are historical stages, not current deployment approval.

## Before a release

1. Review the exact source diff, green CI and any remaining limitations;
   preserve the legacy release and tag the reviewed commit. A source merge or
   tag does not by itself authorize a hosted deployment.
2. From the pinned commit, run the normal CI/build and a Wrangler dry run of
   `prototype/room/hosted-worker.mjs` (not the local worker). Record the exact
   commit, rules hash and bundle checksum. Keep the previous compatible bundle,
   configuration and Worker version for rollback.
3. Obtain a bounded private test approval. Verify the existing Free entitlement,
   quota headroom, exact owner-only Access application and HTTPS origin;
   no public route, preview/version URLs, new DNS, bypass or paid resources.
   No active or pending rooms when the rules hash changes. Wait for natural
   expiry or explicit authorized retirement; start **fresh rooms** and reload
   browsers. Never replay an old room under a different rules hash.
4. Keep the existing signed Access gate on every request and WebSocket
   connection, exact single owner email/issuer/audience, same-origin checks,
   server-held setup secret and approved setup cutoff. The two role tokens
   remain separate and private, never in source, URLs or logs.
5. Use the exact canary opt-in: hosted mode, domain checkpoints, bounded
   compact replay; explicit lossless wire packing for Large. Keep **2 rooms,
   180 accepted events/room on the original canary (500 only on the explicitly
   reviewed persistent custom host [long-match candidate](long-match-restoration.md)),
   256 KiB private frames, 768 KiB derived state,
   one-hour room and role TTLs**, unchanged socket/rate limits. Tiny–Medium
   remain valid lower gates; Large is permitted only with packing. Do not raise other caps or change the owner-only audience to make a failing
   test pass.

The exact binding names and earlier setup procedure are in the
[private checkpoint canary](private-small-checkpoint-canary.md) and
[Large wire gate](large-wire-canary.md).

## Verify and stop

- With the candidate's exact version, confirm anonymous HTML/JS/assets/API/WSS
  and alternate origins fail closed; only the approved owner can open the game.
- Open a fresh room in two independent authenticated browser profiles with
  different role tokens. Check full map, turn flow, fire/sack, queued movement,
  fog-safe routes, denied/stale orders, reconnect/idle restore and match
  completion. Test Large separately within the same limits; monitor actual
  Worker/DO wall time, CPU, errors, quotas and browser response latency.
- Stop on privacy or state mismatch, repeated errors, quota pressure or
  persistent poor latency. Disable new setup/route and preserve state; never
  switch incompatible code with active rooms. After expiry, restore the exact
  prior compatible version/config or keep the route disabled. Do not delete
  the namespace or migrate storage as a rollback shortcut.
- Record tested version, actual outcome and limits. Public hosting, broader
  access, production domain changes and new costs require separate review.

## Project closure

Once the exact stable release passes the owner's authenticated private
verification: preserve a versioned stable tag and compatible rollback,
then separately verify and approve the `generals.danielmoniz.com` route,
DNS/TLS, Access and intended audience before making it live. Only after the
actual destination opens as intended, add and verify a genuine link from
Daniel's personal website (including its access expectations). This public
hostname and portfolio link are follow-up steps, not part of the private
preview gate. A basic AI opponent and broad UI polish follow resurrection.
