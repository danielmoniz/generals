# Authoritative local Generals rooms

This prototype runs the **original Generals rules** in a SQLite-backed Cloudflare Durable Object using local Miniflare/workerd. It is separate from the legacy browser peer relay. No Cloudflare account or hosted deployment is needed.

```sh
cd prototype/room
npm ci
npm test
npm start
```

The local server prints the URL and two temporary private role tokens as JSON. Open `http://127.0.0.1:5085/play` in two independent browsers, enter room `local` and a different token in each. Select a friendly unit, click a highlighted destination or a listed action, then End Turn. The diagnostic map is intentionally simple: the original graphics/lobby are not yet connected to the authoritative transport.

The automated tests cover the original toy room feasibility check and an actual Generals match: independently authenticated players, private fog views, legal commands, strict turn/sequence checks, rejection of malformed/spoofed/duplicate/stale/out-of-turn requests, two room namespaces, replay reconstruction after destroying the runtime, reconnect and natural victory. Browser tokens use a negotiated WebSocket subprotocol, never URL parameters. The server persists accepted commands and reconstructs from the original deterministic seed and ordered log. Each saved room is pinned to the exact generated rules-source hash; incompatible builds cannot silently replay it. This prototype stops accepting actions at 500 events.

From the repo root, after installing Python Playwright and Chromium:

```sh
python tools/authoritative-browser-probe.py
python tools/authoritative-browser-probe.py --ui
```

These exercise two real independent Chromium instances through the authenticated protocol and through visible controls, respectively. Use `CHROMIUM_PATH` to specify a Chromium binary.

## Not yet deployable

The fixture has static, ephemeral room membership, no lobby/accounts, no revocation or rate limits, and no replay compaction. It accepts only the currently exposed atomic player actions (not every multistep legacy action). Inactive fog views intentionally hide live opponent positions. The server's authentication layer is not production-ready; the test runner is private and bounded.

The example Wrangler configuration is for a separate canary namespace, not a deployment instruction. A private hosted canary needs explicit approval, scoped credentials and rate limits, room quotas/cleanup and measured log bounds, protected browser transport, cold-start and CPU measurements, and a test of actual hosted WebSocket hibernation. Never expose the old peer relay or replace the original UI until parity is established.

Official [Cloudflare Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) permits SQLite on the free plan and currently lists 100,000 DO requests/day, 13,000 GB-s/day and 100,000 rows written/day, with over-limit errors rather than automatic paid usage on Free. [DO CPU/storage limits](https://developers.cloudflare.com/durable-objects/platform/limits/) and existing account usage still need verification before deployment. No hosted resources were created.

The original toy proof remains in `worker.mjs`/`room.test.mjs`; it tests protocol mechanics independent of gameplay.
