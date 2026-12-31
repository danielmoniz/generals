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
