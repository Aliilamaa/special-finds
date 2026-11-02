# WP8 — Penetration test and retest handoff

**Status: deferred by the owner (2026-10-24)** in favour of the production launch. WP8 needs its own written approval from the store owner. It may begin only after the
WP1-B staging rebuild is complete and the owner confirms the targets below. Nothing in this document authorizes
testing by itself.

Context: Special Finds is a small boutique store with a public storefront (guest checkout, cash on delivery), an
Admin app, and an Express API in a Cloudflare Container behind a Worker. It uses PostgreSQL on Neon, media on
R2 and email through Resend. The Tier 1 security sweep (WP1–WP7) is described in `server/SECURITY-SWEEP.md`; the
runbooks are in `server/PRODUCTION.md`.

## 1. Targets

| Target | In scope | Notes |
|---|---|---|
| Staging host (the hostname from decision D1, behind Cloudflare Access on the whole host) | Yes | Storefront, `/admin*`, every `/api/v1/*` route, the Admin realtime WebSocket |
| Staging media hostname or bucket (D2) | Read and upload paths only | Uploads go only through the Admin API |
| Local candidate stack (the reviewed patch on the tester's machine, test database) | Yes | For code-level and destructive tests that must not touch staging |
| `specialfindslb.com`, `www.`, `media.`, the production Worker, the production Neon project | **No** | Production is not deployed. Even when it is, it stays out of scope unless approved separately |
| The retained Neon project, the shared `special-finds-media` bucket | **No** | Never touch them, not even read-only. (The pre-WP1 staging Worker and its Container were deleted on 2026-10-23; the credentials they held are tracked for rotation in the register) |
| Cloudflare, Neon, Resend and R2 platforms; other tenants; the owner's accounts | **No** | |

The staging configuration must be the final one, not a temporary one (review note 4). Retest the Admin and auth
gating, and the public routes, with the production Worker rules where they differ. Since the owner's 2026-10-25
decision, production has no Access in front of the Admin: `/admin` opens the app's own sign-in (username and
password; sessions 1 h idle, 6 h absolute; at most 3 reset emails per Admin per hour), served on the apex host only.
The production Admin login and reset forms are therefore public, in scope for WP8 on staging with Access
satisfied by the tester's identity. Keep checkout paused during transition checks. The
owner's single smoke Order needs its own exception, described before it is placed.

## 2. Accounts and access

- **Cloudflare Access:** each tester gets a named identity on the staging Access application, with independent
  MFA (security key or platform biometrics; TOTP only as a backup). Remove it at cleanup.
- **Automation:** one staging-only service token with a duration of 7 days or less. The organization runs in
  strict mode, so only Service Auth policies accept it. It never reaches an Admin session: Admin APIs still need
  the app cookie.
- **App Admin:** one tester Admin per tester, created with `npm run admin:create` on staging. Testers never use
  the owner's Admin account.
- **Email:** staging runs `EMAIL_DELIVERY=sink`, so no message leaves the system. If a Resend test is approved
  later, the recipient allowlist (`EMAIL_RECIPIENT_ALLOWLIST`) must contain only tester-owned addresses.

## 3. Fixtures

- **Catalogue:** active Products with stock, a configurable Product, one Product already ordered (archive-only)
  and one never ordered, Categories, Brands and media.
- **Orders:** at least one in each status (Pending, Confirmed, Out for delivery, Delivery failed, Cancelled, and
  cancelled through ordinary cancellation; historical spam events may remain); outbox rows that are pending, sent, held and expired; security events.
- The local pattern for seeding through the real services is `server/drills/restore-drill.js` (`seed`).
- Before testing starts, record a baseline:
  - `npm run recovery -- facts` (row counts, migration head, marker);
  - `npm run recovery -- integrity` (must be clean);
  - a backup (`npm run recovery -- backup`).

## 4. Permitted techniques

- **Authentication and sessions:**
  - login, logout and logout-all;
  - the 12-hour idle and 7-day absolute session limits;
  - password reset (token guessing within the limits, replay, parallel redemption, expiry);
  - step-up on account and new-order-email changes;
  - Access JWT handling (audience, issuer, expiry, missing or forged assertions).
- **Authorization:**
  - every Admin route without a session, with a stale session and with a revoked session;
  - IDOR on Order, Product and Media ids;
  - a cross-site Origin on every mutation;
  - the realtime socket's authentication and Origin check.
- **Input handling:**
  - SQL injection, XSS (stored and reflected) and header injection;
  - path canonicalization (case, dot segments, encoded separators, trailing slashes; there is one expected 404
    rule);
  - JSON parsing limits, content types and the upload pipeline (3 MB, image types only, 8 active images).
- **Business logic:**
  - checkout tampering (prices, quantities, lines, delivery fee);
  - replay and idempotency;
  - the per-contact caps, including mailbox aliasing;
  - stock reservation races;
  - refusal of retired single/bulk spam cancellation; ordinary cancellation and its history;
  - the kill switch;
  - archive-only products;
  - Admin-only verified Whish recording, unique references, concurrency and invalid transitions; COD-only customer checkout.
- **Abuse controls, within the limits in section 5:**
  - the checkout attempt limits (per IPv4 address or IPv6 /64, and global);
  - the Track Order, login, reset and step-up limits;
  - the customer-email budget.
- **Headers and configuration:**
  - CSP (`base-uri 'none'`), HSTS, `nosniff`, cache headers on API responses;
  - `workers.dev` and preview URLs disabled;
  - r2.dev disabled;
  - the minimum TLS version on the zone and on the R2 custom domain.
- **Recovery:** a restore of a staging backup into a new database (owner-run) under the restore fence
  (`MAINTENANCE_MODE=on`): while fenced, no API request, WebSocket or email may reach the restored database; after
  the post-restore quarantine, old sessions are refused and held email stays unsent.

## 5. Limits

- **Rate:** at most 5 requests per second sustained per tester, with bursts of up to 100 requests only to
  measure a limit, at most once per limit per hour. No volumetric or distributed load, and no slow-loris or
  connection-exhaustion tests. The app runs as one Container instance, so a flood would take the whole staging
  stack down.
- **Data:** at most 500 test Orders and 200 uploads (50 MB in total).
- **Time:** working hours agreed with the owner, announced in advance.
- **Cost:** Neon stays on the Free plan (owner decision 2026-10-23), but Neon Free alone does not make the test
  free. Cloudflare Workers, Containers and R2 (and related services) bill or meter separately, under the account's
  own plan and allowances. This handoff sets no budget: agree any cost limit with the owner before testing.
  - Neon's Free compute allowance, 100 CU-hours a month, is per project. With separate staging and production
    projects, exhausting staging's allowance suspends staging's compute for the rest of the month, not production's.
  - Keep the staging database idle between sessions. Check the staging project's Neon Usage page before and after
    each session, and stop if this month's usage passes 50 CU-hours (or the limit agreed with the owner).
  - Check Cloudflare's usage for Workers, Containers and R2 before and after each session as well.
- **Credentials:** use only the accounts above. Do not try discovered or guessed credentials on any other system.

## 6. Stop conditions

Stop at once and tell the owner if any of these happens:

- any response, data or credential from production, the retained project or the shared bucket;
- any email delivered outside the sink, or to an address not on the allowlist;
- the staging project's Neon usage passes 50 CU-hours this month, or Neon or Cloudflare usage grows unexpectedly;
- staging unavailable for more than 15 minutes, or not recovering on its own after a limit test;
- the integrity SQL reports a problem not explained by the test fixtures;
- a secret, token or personal data found anywhere it should not be;
- a Critical finding. Pause the related tests until the owner decides.

## 7. Cleanup

At the end of testing:

- Cancel or expire leftover held emails: `npm run email:list`, then `email:cancel`.
- Sign out every tester Admin everywhere, then disable or delete those accounts.
- Revoke the service token and remove the tester identities from Access.
- Have the owner remove test uploads from the staging bucket. Deletion is permanent, so it needs an
  owner-approved list.
- Restore the baseline or reseed staging, as the owner decides.
- Rotate any credential exposed during the test.
- Rerun `npm run recovery -- integrity` and compare `facts` with the baseline.

## 8. Evidence and reporting

- For every finding, give:
  - the time in UTC;
  - the target and the route;
  - the full request and response, with secrets redacted;
  - the `X-Request-Id` response header (every API response carries one; it matches `security_events.request_id`
    and the Container logs).
- Each finding needs:
  - severity, with the rationale;
  - reproduction steps;
  - impact;
  - the affected component (file or route where known);
  - a suggested fix;
  - a retest result after the fix.
- Attach:
  - the integrity SQL output from before and after;
  - the `security_events` rows written during the test window;
  - the alert emails received (the Overview has no Security card since 2026-10-25).

## 9. Retest list from the sweep

Every test ID below passed locally (see the register). WP8 confirms each one on staging, under the final
configuration:

- **Access and admin sessions:**
  - T-A01–A03 (resets);
  - T-A13–A15 (logout-all, step-up, notices);
  - T-B01, T-B02 (every Admin route × invalid session or bad Origin);
  - T-B08 (canonical paths, Worker and app);
  - T-L01–L07 (Access gating, human and machine).
- **Checkout and email:**
  - T-C02, C03, C05, C07, C09, C10, C11 (checkout abuse controls and minimized customer emails);
  - T-I04–I07 (outbox idempotency, expiry, hold and release, unique keys).
- **Database:** T-D04 (archive-only), T-D06, T-D07 (runtime role and timeouts).
- **Recovery:** T-K01, K04, K05 (restore, media manifest, post-restore) and the restore fence. The local drill,
  fence rehearsal included, passed on 2026-10-23. Still owed: a timed restore into a new Neon database, and the
  fence on Cloudflare. Neon's Free history window is up to 6 hours and 1 GB of changes; the 7-day target is
  deferred.
- **Container:** T-N01 (constrained-Container burst; not yet run).
- **Logs and alerts:** T-O01, O02 (log scope, alert once per window).
- **Errors:** T-F07 (typed 4xx).

## 10. Known and accepted residual risks (do not report as new unless the impact differs)

- Reservations do not expire (D25). Within the caps, a determined abuser can still hold stock until the owner
  cancels the Orders through ordinary cancellation (which sends customer email).
- The checkout and login attempt limits live in memory in the single instance and reset when it restarts. The
  per-contact caps and the per-Admin reset cap are in the database.
- Production Admin sign-in is public, with no second factor and no Turnstile (owner decision 2026-10-25; Turnstile
  deferred). Its protections are the per-client and per-username limits, generic errors, the failed sign-in alert
  and the 6 h / 1 h session limits. Online password guessing at those limits is an accepted risk; report a bypass
  of the limits, not the absence of MFA.
- R2 has no write-only token. Backup copies rely on a bucket lock, which an account admin can remove.
- Not stated in the providers' documentation: whether Access independent MFA is available on the Zero Trust Free
  plan (check the dashboard). Container application deletion was rehearsed instead on 2026-10-23: it stops the
  running process, and no Container can start until a new `wrangler deploy` (`PRODUCTION.md` → Retiring a Container
  application).
- A Worker variable or secret change reaches the running Container only through the configuration check in
  `cloudflare/worker.js`: the first request after the change fails, then the instance is replaced (11–16 s in the
  rehearsal). Don't report that one failed request as new.
- `wrangler dev` crashes on the owner's Windows machine (workerd). The Worker is verified by unit tests and dry
  runs.
