# Private hosted canary — readiness gate

**Do not deploy yet.** The real rules run locally in workerd; this is evidence
that Cloudflare is technically plausible, not an authorization or production
readiness claim.

1. Keep the original peer-relay game offline. Create only a separate Worker and
   SQLite DO namespace after explicit approval, using the example Wrangler
   config. No production domain/DNS changes.
2. Use the tested private invitation-only setup key, credential rotation, expiry,
   revocation, cleanup, persistent rate limits and origin guards. Independently
   configure edge access and unauthenticated rate limits; Origin is not an
   authentication mechanism for direct clients. Verify HTTPS/WSS.
3. Initially allow tiny maps, two rooms and the conservative 180-event cap.
   The local policy can be adjusted only after measured hosted tests. The final local 500-event test accepted 500 replans in 119s
   (about 0.24s/command including full legal-view generation), restored the
   exact private frame in 5.4s after runtime loss, and rejected event 501.
   Earlier, less strict validation took 21.5s to accept and 12s to replay.
   Those are local measurements, not a safe hosted latency guarantee.
   Completed-turn checkpoints now improve exact replay while preserving the
   bounded complete log and a tested corruption fallback. Do not claim
   unrestricted large-map support.
4. Preserve exact rules hash for active matches or retire them gracefully
   before changing the runtime. Verify actual idle hibernation and reconnect
   on the hosted service, not just local runtime reconstruction.
5. Confirm current account tier, other usage and limits. [Cloudflare's
   Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
   currently includes SQLite DOs on Free: 100,000 requests/day, 13,000 GB-s/day,
   100,000 rows written/day; exceeding a free quota causes failures. Check [CPU
   and storage limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
   and avoid paid resources. The local proof used no Cloudflare account.
6. Have Daniel and one invited tester play the same real match from independent
   browsers; inspect fog, assets, setup, reconnect, and completion. Compare
   results to automated game traces. Keep the old master and rescue branch
   available; never swap public deployment until a separate review.

Remaining product work: hosted idle hibernation and measured CPU/storage/latency,
edge access, larger-map support, deeper battle reports and optional UI polish.
Do not revisit incomplete Siege until the base is reliable.


## Minimal authorized canary runbook

**Approval gate:** Daniel must authorize a separate temporary private Worker and
SQLite DO, and confirm the existing account's free limits. No domain changes,
paid services, public URL sharing or production replacement.

- Build the pinned rescue commit with `npm ci`, `npm run headless:build` and
  `node prototype/room/build-assets.cjs`; verify local CI first. Use the example
  Wrangler config only as a template. It disables workers.dev and preview URLs
  by default and has no live setup key. Local bundling with Wrangler 4.177.0
  and `deploy --dry-run --config wrangler.example.jsonc` passed (537 KiB
  uncompressed, 154 KiB gzip); the legacy duplicate location default emits
  a warning but the effective default is unchanged. No upload occurred.
- Use a unique Worker name, one exact allowed workers.dev HTTPS origin, two
  rooms, tiny maps and 180 events maximum. Before exposing the URL, set a
  hostname-specific Access allow-list for Daniel and one tester. Cloudflare
  explicitly states that [Worker-level Access does not support WebSocket
  upgrades](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#protect-one-worker);
  use [hostname-based Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#protect-a-specific-hostname-custom-domain-or-path)
  instead. Disable all other hostnames/version URLs. If private access or free
  plan limits cannot be verified, stop, rather than exposing an unauthenticated
  game. This does not change account-wide Access settings.
- After approval, configure a fresh randomly generated setup key via Wrangler
  secret storage, expiry as an absolute epoch-millisecond variable, exact
  origin and two-room quota. Never place the secret in the repository, command
  text, URL or logs. Bind only the canary DO namespace. Verify anonymous access
  is denied; verify approved users can reach the configured page and upgrade
  to WSS. The setup key and per-role tokens remain independently required.
- Verify two independent browser users complete an entire tiny match, recover
  after idle and browser refresh, and cannot read or control the other role.
  Re-test expired/revoked token, duplicate and wrong-turn messages, untouched
  separate room. Watch dashboard request/error, DO duration, CPU, storage rows
  and latency metrics (not token/header/body logging); compare to the actual
  free-tier entitlement and stop on repeated errors, quota pressure or
  sustained poor latency. Test a second match only if the first is healthy.
- Record exact Worker version and rules hash. Rollback remains fail-closed:
  stop new setup by expiring the key or disabling the canary route; finish or
  explicitly retire its test rooms before any incompatible rules upgrade.
  [Cloudflare rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
  does not guarantee recovery across incompatible DO schemas/migrations. Retain
  the last compatible version and don't delete data/namespace as a rollback
  shortcut. Cleanup and resource removal require an explicit final check.

Local measurements: the completed 25×15 city-supply/fire match accepted 105
commands across 21 turns, natural winner, exact independent role frames and
three complete runtime recreations. Max private frame 108,691 bytes; cold
replay+GET at event 105 13.3s (separate runtime boot 3.2s); action p95 833ms
movement, 650ms unit action, 1.49s end turn. Medium 33×19 workload reached
76 commands/12 turns with exact state and two earlier successful full
reconnections; final diagnostic completed beyond its old six-minute test
timeout, so it is not a green test case. Maximum private frame 153,660 bytes,
final cold replay+GET 13.8s. Current exact medium compact replay was only
~7% faster than chronology in one local run. This is why the initial hosted
canary must be tiny and private, not advertised as robust larger-map hosting.

## Hosted entry: additional fail-closed Access checks

Use only `prototype/room/hosted-worker.mjs` (the example Wrangler config
selects it). The original `generals-worker.mjs` is the offline emulator entry
for existing local lifecycle tests, not a deployable private endpoint.
Set `GENERALS_HOSTED=1`, `GENERALS_ALLOWED_ORIGIN` (exact HTTPS workers.dev
origin, no trailing slash), `GENERALS_ACCESS_ISSUER` (exact HTTPS team
cloudflareaccess.com origin, no trailing slash), `GENERALS_ACCESS_AUD`
(the app audience), and `GENERALS_ACCESS_EMAILS` (comma-separated exact
allowed email addresses), and `GENERALS_ACCESS_OWNER_EMAIL` (the one
allowlisted owner permitted to administer rooms). Configure the independent room setup secret only
as a Workers secret; never commit it or send it in URLs. Do not enable
preview URLs or add domains. The hostname-scoped Access allow policy is
still mandatory, including anonymous-rate controls.

Every hosted request is checked before routing, including health, HTML,
JavaScript, assets, room APIs and WebSocket upgrades. The gate validates
RS256 signatures against the team's JWKS (60-second per-isolate cache; no
stale fallback), issuer, audience, expiry, optional not-before, and exact
email. It rejects alternate origins, cross-origin upgrades/mutations and
query strings. HTTP responses are private/no-store. Upgrade response objects
are unchanged, and player-specific room tokens remain independently required.
An established socket is governed by the existing room token/expiry checks;
Access JWT checks run at each connection or reconnect, not each WS message.

Run `npm run test:access` before bundling the hosted entry. The standalone suite uses
locally generated RSA keys and mocked JWKS. The room suite also boots the
actual hosted entry in local workerd with mock JWKS, checks every route,
private asset cache headers, independent setup/player credentials and
WebSocket 101. Neither suite proves edge Access, actual hosted WebSockets,
or free-tier latency. Keep route disabled until
privacy checks and the owner-only connectivity test are verified.

### Owner-authenticated setup (hosted only)

The dedicated hosted wrapper checks the verified Access assertion again for
its exact owner email before injecting the server-held setup key on only the
existing same-origin room administration routes: POST /rooms, POST
/rooms/cleanup, POST /rooms/<id>/roles/<side>/{rotate,revoke}, and DELETE
/rooms/<id>. Browser-supplied Authorization and Upgrade headers are rejected
on these routes. No credential injection on player room requests or any
other endpoint. The core still enforces the independent setup expiry and
room cap; keep the setup key as a Workers secret. The hosted UI omits both
key inputs, while the local fixture UI still requires them. Player tokens
remain independently generated and required even for the owner.
