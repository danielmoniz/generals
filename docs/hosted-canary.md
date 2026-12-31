# Private hosted canary — readiness gate

**Do not deploy yet.** The real rules run locally in workerd; this is evidence
that Cloudflare is technically plausible, not an authorization or production
readiness claim.

1. Keep the original peer-relay game offline. Create only a separate Worker and
   SQLite DO namespace after explicit approval, using the example Wrangler
   config. No production domain/DNS changes.
2. Start with a private invitation-only setup key; rotate/expire capabilities,
   revoke rooms, delete expired DBs, rate-limit setup/commands, and ensure
   only an approved origin can access the canary. Verify HTTPS/WSS.
3. Initially allow miniature/tiny maps, a very small room quota, and a measured
   event cap. The final local 500-event test accepted 500 replans in 119s
   (about 0.24s/command including full legal-view generation), restored the
   exact private frame in 5.4s after runtime loss, and rejected event 501.
   Earlier, less strict validation took 21.5s to accept and 12s to replay.
   Those are local measurements, not a safe hosted latency guarantee.
   Improve replay compaction or keep the initial canary cap far lower. Do not claim unrestricted large-map support.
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

Remaining product work: larger-map and long-game coverage, original ancillary
overlays and detailed reports, a polished lobby UX, then Siege only once the
base behaves reliably.
