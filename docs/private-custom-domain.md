# Private custom domain

`https://generals.danielmoniz.com` is an explicit, separate private-host choice.
It is **not** a public launch, broad host allowlist, or a drop-in alias for the
existing `workers.dev` canary.

## What changes

Both the hosted configuration policy and signed Access gate must agree on the
exact hostname. `GENERALS_HOSTED_CUSTOM_DOMAIN=1` chooses only the HTTPS
custom host; without it the established canary keeps its original origin.
The custom host additionally requires the existing domain-canary opt-in and
all its narrow owner, transport, map and room constraints. There is no
unrestricted custom hostname or lower-map fallback. Signed assertions must
match the configured exact application audience and team issuer. A new
hostname does not confer runtime authorization by itself.

## Provision only when separately authorized

1. Preserve the existing canary Worker/version, Access app and DO namespace.
   Don't alter ongoing matches. Verify Free Workers/Zero Trust entitlement,
   quota headroom, active zone, and no existing DNS/Worker-host/Access
   conflict. The custom-domain certificate can make the hostname public in
   Certificate Transparency logs; that never changes the private audience.
2. Create a separate, **exact hostname** self-hosted Access application for
   the new domain. Use the existing single verified owner email plus account
   member requirement; no guests, account-wide rules, bypass or broad email
   domain. Read back the policy, team issuer and *new* unique app AUD.
3. Build and record the commit, rules hash and bundle checksum of
   `prototype/room/hosted-worker.mjs`, not the local entry. Use a separate
   Worker (for example `generals-private-custom`) and a new, own SQLite DO
   class namespace, not the original canary's namespace ID. Disable
   `workers.dev` and all previews; add no route yet. For the first script
   upload, use the `GENERALS_ROOMS_DO` binding with class `GeneralsRoom`
   and the SQLite create migration. Script-upload multipart metadata uses
   `"migrations":{"new_tag":"v1","new_sqlite_classes":["GeneralsRoom"]}`
   (no old tag). Do not apply that migration to the old Worker or share state.
4. Generate and securely store a distinct 64-hex server-only setup secret
   (never in source/logs). The signed owner may create rooms at any time
   with the explicit persistent-setup opt-in below; this affects only
   setup authorization, not Access or room capabilities/expiry. Without the
   opt-in, the original expiring setup window still applies. Do not open
   simultaneous test windows on the old canary against the same account quota.
5. Verify the freshly uploaded version, exact classes/namespace binding,
   disabled workers.dev and preview URLs, owner policy, no alternative routes,
   and that no old rooms are being reused. Only then attach the Worker Custom
   Domain for the exact requested host using the existing zone and the new
   Worker. Cloudflare creates DNS and certificate automatically; do not
   manually add a competing CNAME. Confirm TLS/DNS, hostname-only Access and
   an unauthenticated denial for HTML, JS, assets, API and real WS Upgrade.
   Confirm alternate/version/preview hosts are disabled or denied. Fail
   closed and stop on any unexpected accessibility.
6. When actually playing, use fresh rooms and separate role capabilities.
   Re-run the [restoration release checklist](restoration-release-checklist.md)
   with the exact version/hostname, including independent browser roles
   and Large validation. Hosted CPU/latency remains to be measured against
   the applicable Free quota. Preserve the prior canary during this work.
   Do not delete any Durable Objects or expose routes to roll back.

## Exact new Worker bindings

All bindings and caps are the same as the final private candidate unless
explicitly changed below. Keep defaults for rate, pending, compact replay,
checkpoint/wire and socket limits; do not increase them.

| Binding | Value |
|---|---|
| `GENERALS_HOSTED` | `1` |
| `GENERALS_HOSTED_DOMAIN_CANARY` | `1` |
| `GENERALS_HOSTED_CUSTOM_DOMAIN` | `1` |
| `GENERALS_DOMAIN_CHECKPOINTS` | `1` |
| `GENERALS_ALLOWED_ORIGIN` | `https://generals.danielmoniz.com` |
| `GENERALS_ACCESS_ISSUER`, `GENERALS_ACCESS_AUD` | Verified existing issuer, **new** exact app audience |
| `GENERALS_ACCESS_EMAILS`, `GENERALS_ACCESS_OWNER_EMAIL` | Identical single verified owner email |
| `GENERALS_ROOMS_DO` | New Worker-local SQLite `GeneralsRoom` namespace |
| `GENERALS_SETUP_SECRET` | Distinct secret (64 lower-case hex) |
| `GENERALS_HOSTED_PERSISTENT_SETUP` | `1` for verified owner-only custom domain; absent or `0` retains the time gate |
| `GENERALS_SETUP_EXPIRES_AT_MS` | Optional only with persistent setup; otherwise required absolute epoch milliseconds |
| `GENERALS_MAX_ROOMS`, `GENERALS_MAX_EVENTS` | `2`, `180` legacy; explicit `500` only for the reviewed persistent custom-host [long-match candidate](long-match-restoration.md) |
| `GENERALS_MAX_FRAME_BYTES` | `262144` |
| `GENERALS_ROOM_TTL_MS`, `GENERALS_CAPABILITY_TTL_MS` | `3600000`, `3600000` |
| `GENERALS_MAX_MAP_SIZE`, `GENERALS_WIRE_PACKING` | `large`, `1` (or smaller enabled map gate) |

No fixtures, no `GENERALS_DOMAIN_CADENCE=1`, no
`GENERALS_COMPACT_TURNS=0`, no public route or paid features. 768 KiB
derived-state cap remains unchanged. Public access and a portfolio link
are different launch decisions.

The optional 500-event binding does not reset or migrate in-progress rooms.
It requires exact owner-only persistent custom-domain configuration and leaves
all other limits unchanged. Set the binding only for the reviewed candidate;
the old canary remains at 180. Retain the pre-upgrade compatible version/config
for rollback (which makes longer existing rooms read-only at that cap).

## Verification in development

`hosted-custom-domain.test.mjs` exercises exact opt-in configuration with the
old canary unaffected, signed owner-only authorization at the custom hostname,
wrong audience/identity/host and missing assertion denial, rendered assets,
packed Large room creation, independent role WebSockets, expired Access JWT denial, two-room cap, end-turn and exact
reconnection using Miniflare. Existing rendered Chromium/Firefox and full
room suites remain required. The local signed test is not proof of the
actual Cloudflare Access configuration or hosted performance.

Official setup references: [Worker Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/),
[hostname-based Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/),
[Access JWT validation](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/),
[SQLite class migration REST format](https://developers.cloudflare.com/durable-objects/reference/durable-object-class-migrations-legacy/#rest-api-migrations-format).
