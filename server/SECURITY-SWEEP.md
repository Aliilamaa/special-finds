# Security sweep — progress register

**Local corrections, 2026-11-02 (not deployed):** the current owner instructions supersede D10 and D24 for this working tree. Single/bulk spam cancellation is retired; ordinary cancellation retains status history and its customer email. Whish recording is restored only for authenticated Admin on confirmed unpaid Orders, with verified receipt and a unique transaction reference. Customer checkout remains COD-only. Historical rows below remain evidence of the earlier release, not instructions to restore its behavior.

Single register for the Tier 1 sweep (WP1–WP7). Sources: Security Sweep R2 + Addendum R2.1
(`~/.claude/plans/floofy-watching-quiche.md`), WP1 plan revision 3 (`~/.claude/plans/composed-herding-wilkes.md`),
WP0 evidence (session 3494fd20 `wp0/evidence/`), and the owner approvals recorded in the project memory.
Risk (Rxx), test (T-xxx) and decision (Dxx) IDs are the plan's.

**Status values.** *Implemented*: code or document exists, not yet run. *Locally verified*: the named tests ran and
passed on this machine (local DB, disposable Docker PostgreSQL, fake providers). *Provider-verified*: checked on the
real Cloudflare/Neon/Resend resource. *Blocked*: waits for an owner decision, approval or provider action (named).
*Deferred*: Tier 2, with its residual risk. Nothing is "done" because code exists.

Baseline: WP1–WP7 reviewed and committed on `main` (`1a3b603`…`00c0377`, 2026-10-23). Later rows name their own evidence.

| Package | Code and local verification | Provider / owner side |
|---|---|---|
| WP1 Isolation | WP1-A locally verified (Docker bootstrap and runtime-role suites) | WP1-B decisions recorded 2026-10-23. Old staging Container application deleted (provider-verified). The rest waits on the owner's dashboard steps |
| WP2 Admin access | Locally verified (API, Worker, G3 UI); production Admin login without Access (2026-10-25) locally verified | Provider-verified 2026-10-25: release `4db1b7e` deployed (Worker `dfa51e98`), then the owner's temporary Access Bypass; `/admin` is the app's own sign-in. Access application and "Production Admin Owner" policy kept for rollback; retiring them or making the Bypass permanent is a separate review |
| WP3 Checkout and email abuse | Locally verified (API, concurrency, G3 UI) | — |
| WP4 Database roles and bounds | Locally verified (Docker) | TLS to Neon verified at WP1-B |
| WP5 Edge (code side) | Locally verified (config and header tests) | Provider-verified 2026-10-27: minimum TLS 1.2, HSTS stage 1, No-Sniff, DMARC `p=none`, bucket-scoped tokens, old credentials revoked. Open: media `nosniff` rule, www Redirect Rule, Web Analytics injection (WP5 rows). Account MFA deferred by the owner |
| WP6 Minimum detection | Locally verified (signals, alerts); the Overview card removed by owner decision 2026-10-25 | Provider signals are manual (runbook) |
| WP7 Recoverability | Locally verified (restore drill with the restore fence, quarantine, integrity, media) | D27 decided: Neon stays on Free (recovery inside Neon up to 6 h and 1 GB of changes; the 7-day target deferred). D28 done: key with a second copy, locked bucket, first backup, timed Neon restore (2026-10-25), daily GitHub Actions backup active 2026-10-27 (first scheduled runs pending) |

WP7 and the sweep are **not complete** while the provider-side items above remain open. **WP8 (the full penetration test) is deferred** by the owner (2026-10-24): the objective is now a clean public launch through the launch checklist (PRODUCTION.md).

## WP1 — Isolation

| Requirement | Status | Evidence / blocker |
|---|---|---|
| `DEPLOY_ENV` identity; production identifiers refused outside production; PG* refused; staging host allowlist (A1) | Locally verified | `config.test.js` |
| Sink transport and recipient allowlist, password resets included (A2, B4.3) | Locally verified | `email-isolation.test.js` (provider traffic blocked, not forwarded) |
| Per-connection guard and `deployment_environment` marker (A3.1–A3.2, B4.2) | Locally verified | `safety.test.js`, `staging-bootstrap.test.js` |
| Runtime privilege matrix, reconcile, effective-rights verify incl. grant options at every level (A3.3) | Locally verified | `staging-bootstrap.test.js` drift cases (Docker) |
| Bootstrap with transactional CREATE ROLE; partial-failure behaviour (A3.4) | Locally verified | `staging-bootstrap.test.js` (Docker, operator only) |
| Runtime-role positive flow and denials, T-D06/T-D07 subset (A3.5) | Locally verified | `staging-runtime-role.test.js` (real LOGIN role) |
| `db:verify-runtime` preflight stops before any probe | Locally verified | `staging-runtime-role.test.js` |
| Staging Access gate: assets, API, WS; machine identity staging-only (A4, T-L07 local) | Locally verified | `cloudflare-deployment.test.js` |
| Per-environment `_headers`, build hook, artifact check (A5) | Locally verified | `cloudflare-deployment.test.js`; builds; `wrangler dev` custom build passed |
| Migration checksums cover the file's bytes; `.gitattributes` pins LF (2026-10-23) | Locally verified | With `core.autocrlf=true`, the files changed on 10-23 were checked out as CRLF: the test database refused 019–022 as modified, and a staging bootstrap from that copy would have recorded checksums that differ from the committed files. Working copies restored to LF (identical to the index) |
| `wrangler dev` end to end | Blocked | `workerd` crashes on this Windows machine even for a hello-world Worker (VC++ runtime suspected) |
| Container retirement rehearsal (disposable Worker, dummy credentials, 2026-10-23) | Provider-verified | `containers delete` sent SIGTERM to the running process within about 2 s. Afterwards no Container could start for 17 minutes ("no container application assigned to this Durable Object namespace"), through requests, a secret change and a rollback to the first version with older credentials. Only `wrangler deploy` recreated the application, and its first instance started with the rolled-back credential. Details: `PRODUCTION.md` → Retiring a Container application |
| Old staging Container application `a037e644…` deleted (2026-10-23 21:53 UTC) | Provider-verified | Before: 0 live instances, one `inactive` instance record created 2026-10-23 04:36 UTC (cause unknown; ingress off since 10-21). After: `No containers found.` and `APPLICATION_NOT_FOUND`, still so 12, 22 and 30 minutes later (the last after the Worker's deletion) |
| Old staging Worker `special-finds-staging` deleted (owner-approved; 2026-10-23 22:16 UTC) | Provider-verified | Before: 10 versions (2026-10-16 to 10-18, current `d04af62f`) holding `DATABASE_URL`, `R2_*` and `RESEND_API_KEY`. After: versions, deployments and secrets each `not found` (10007), no Container application. Unchanged: buckets `special-finds-media` and `special-finds-media-staging`, `media.specialfindslb.com`. The old images stay in the Container registry (code only, no secrets) |
| Recreated staging Worker: history holds only fresh versions with staging credentials (owner requirement) | Blocked | Verify at the first staging deploy: every entry of `wrangler versions list --env staging` is created on or after that deploy; secret names are exactly the staging set and include no `RESEND_API_KEY`; values are set fresh by the owner |
| Rotate the old credentials before launch (owner requirement) | Blocked | Owner, before launch, each after checking for other consumers. In this repository only local loopback URLs exist (no Neon, R2 or Resend values in `.env*`). See the Credential rotation table |
| Staging bucket `special-finds-media-staging` (empty, `r2.dev` off) | Provider-verified | Created 2026-10-23 |
| Staging media host `staging-media.specialfindslb.com` on `special-finds-media-staging` (2026-10-24) | Provider-verified | Connected by the owner. API: active, SSL active, `min_tls_version` 1.2; r2.dev disabled. From outside: TLS 1.0 and 1.1 refused (protocol-version alert), 1.2 and 1.3 accepted with a verified certificate; a missing object 404. Not yet: `nosniff` and HSTS on media responses (zone settings, WP5) |
| Staging R2 token (Object Read & Write, `special-finds-media-staging` only; T-G03 scope) | Provider-verified (2026-10-24) | Created by the owner; values only in `staging-r2.env` outside the repository. Read-only probes with it: list and HEAD on the staging bucket 200 (0 objects); list and HEAD on `special-finds-media` 403. No write attempted |
| WP1-B: Neon project S, bucket token, hostname, Access app, credential rebind, deploy, T-G03/T-I03/T-L01 | Blocked | Owner dashboard steps, given one at a time from 2026-10-23 |

## Dependencies

| Item | Status | Evidence |
|---|---|---|
| `jose@6.2.12` (Worker bundle, devDependency) | Locally verified | `npm audit signatures` |
| body-parser 2.0.0–2.3.0 denial of service through trailing bytes after a compressed body (GHSA-27r3-jxmh-p828, high; in the Container image through Express) | Locally verified fix | `body-parser@2.4.0` within Express 5.2.1's `^2.2.1` (lockfile only; also `qs` 6.16.0 → 6.16.1, which 2.4.0 requires); published through GitHub trusted publishing with SLSA provenance. `npm audit --omit=dev`: 0; the release image resolves `body-parser@2.4.0` and `qs@6.16.1`. 2.4.0 also decodes zstd bodies, which 2.3.0 refused: the full suite caught it (T-F07), and an app-level check keeps zstd a 415 for JSON and media bodies. The full tree still reports `undici` in Wrangler and Miniflare (deploy tooling, not in the image or bundle; npm's fix would downgrade Wrangler to 4.35.0) |
| Vite 8.3.0–8.3.2 advisories GHSA-698v-4r3x-3vcv, -r825-w8mm-5pxw, -587h-7wmj-h5pm, -9jrq-w75r-8gcw, -rq7h-c2jc-7f22, -vfpm-58rq-9qcg (dev server only; not in the image or bundle) | Locally verified fix | `vite@8.3.4` (rolldown 1.2.15, postcss 8.5.31, nanoid 3.3.20); full-tree `npm audit`: 0; both builds, artifact check and dev server smoke pass |

## Open owner decisions and approvals

Asked as one group in the final handoff. Provider facts below were read from the providers' own documentation on
2026-10-22; "unverified" marks what the documentation does not state.

| ID | Decision | Recommendation | Verified facts |
|---|---|---|---|
| D27 | Neon plan and cost control | **Decided 2026-10-23: stay on the Free plan; no paid upgrade or new spending.** The 7-day history target is deferred | Free: instant restore inside a history window of up to 6 hours, capped at 1 GB of changes; 100 CU-hours of compute a month per project, after which that project's compute is suspended until the next month (separate staging and production projects keep each other's allowance; the limit is an outage of that project rather than a bill). Spending notifications and consumption quotas belong to paid plans and are not relied on. Neon Free does not make the deployment cost-free: Cloudflare Workers, Containers and R2 bill or meter separately under the account's own plan. Paid-plan facts for a later decision: Launch $0.106/CU-hour, history $0.20/GB-month, window 1 day by default, 7 at most |
| D28 | Backup runner, storage and key custody (**decided 2026-10-23**, see below) | Owner's machine, daily (Task Scheduler); separate R2 backup bucket with a 35-day lock rule; Object Read & Write token scoped to that bucket; age identity in the password manager plus one offline copy | R2 has no write-only token (every object permission includes read and list); bucket locks block delete and overwrite of existing and new objects per prefix, but an account admin can remove a rule; R2 free tier 10 GB-month, then $0.015/GB-month, egress free |
| WP1-B D1–D7 (**decided 2026-10-23**, see below) | Staging zone/hostnames, media delivery, Neon project S, Access identity and MFA, service-token lifetime, credentials and costs, Container retirement | As in the WP1 plan; production Neon project created new and empty (bootstrap requires it) | Access independent MFA: TOTP, security keys, biometrics, set at org/app/policy level (Free-plan availability unverified). Service tokens: duration chosen at creation (API example 1 year), strict mode on by default and permanent for organizations created on or after 2026-10-05 (only Service Auth policies authorize). Containers: `wrangler containers delete <ID>` exists; what it does to running instances, and any stop-without-delete, are not documented: verify on staging before relying on it |
| WP5 | Edge settings | Zone minimum TLS 1.2 (and the R2 custom domain's own setting); HSTS stage 1 (max-age 1 month, no includeSubDomains, no preload) with the No-Sniff option; disable r2.dev; DMARC/SPF/DKIM; registrar lock; account MFA | Minimum TLS and HSTS are available on Free; HSTS has a No-Sniff option (`X-Content-Type-Options: nosniff`); the zone's minimum TLS does not apply to R2 custom domains; response-header Transform Rules can set a static header (Free-plan rule count unverified) |

### Credential rotation before launch

The deleted Worker `special-finds-staging` held these values. They remain valid at the providers until rotated. Rotate each one only after checking it has no other consumer.

| Credential | Where to check consumers | Rotation | Status |
|---|---|---|---|
| Retained Neon project "Special finds" (now production): the `neondb_owner` connection string. **Done 2026-10-25:** reset twice, and only the new production operator file holds it | Neon → project → Monitoring (active connections, recent activity, including around 2026-10-23 04:36 UTC); any saved connection string in the password manager, terminal profiles or tools | Neon → Roles → reset the password. The database itself stays as it is | Open |
| R2 API token used by the old staging Worker (access key ID, secret, account ID) | Cloudflare → R2 → Manage API tokens: identify the token, its scope (account-wide or `special-finds-media` only) and whether any local tool uses it | Revoke it. Staging gets its own token, scoped to `special-finds-media-staging`; production gets a new one at launch | **Done 2026-10-27:** revoked by the owner. The five tokens in use (staging media, production media, backups ×2, production media read-only) each still list only their own bucket |
| Resend API key used by the old staging Worker | Resend → API Keys (last used) and Logs (any sends after 2026-10-21) | Revoke it. Production gets a new, sending-only key at launch | **Done 2026-10-27:** revoked by the owner. The production key (owner's file) is valid and sending-only (`restricted_api_key`); the Worker's secret sends: a production password reset email accepted by Resend 2026-10-27 01:57:30 UTC (PRODUCTION.md → Launch checklist) |

## WP2 — Admin access hardening

| Requirement | Status | Evidence / blocker |
|---|---|---|
| R29 canonical API paths: Worker 404 before gating; Express exact routing (18 routers + app settings) and a 404 guard for any other ingress | Locally verified | `cloudflare-deployment.test.js` (T-B08 Worker), `admin-access.test.js` (T-B08 app, raw paths) |
| Production Worker Access check on `/api/v1/admin*`, `/api/v1/auth*`, realtime and `/admin*` (B1.3, T-L07) | **Superseded 2026-10-25** (owner decision, see the decisions table) | Production's Admin surface now reaches the app without an Access token; the Admin's own sign-in and session protect it. Kept: the apex-only host check (404 elsewhere), fail closed (503) without a valid `APP_ORIGIN`, the storefront unaffected. Staging keeps the whole-host Access gate unchanged. `cloudflare-deployment.test.js` |
| Access credentials and assertions (`Cf-Access-Jwt-Assertion`, `Cf-Access-Client-Id`, `Cf-Access-Client-Secret`) never reach the Container, in either environment | Locally verified | `cloudflare-deployment.test.js` |
| Deploy refused while staging's Access settings are empty (production no longer needs them) | Locally verified | `checkDist` tests; `wrangler dev` keeps building (`WRANGLER_COMMAND=dev`) |
| Machine identity staging-only, never an app session | Locally verified | policy unit test; Admin APIs still need the app cookie (T-B01) |
| R01: reset token checked before hashing; per-client (IPv6 /64) and global reset limits | Locally verified | T-A01 |
| Review fix 1: reset issuance serialized with account changes. Issuance takes the Admin row lock that `updateAccount` and `admin:create` take, re-checks email and enabled state under it, and sends only after commit to the email it was issued for; `admin:create` now also cancels reset links | Locally verified | `admin-access.test.js`: lookup-before-change and lock-held interleavings (deterministic), mutation-checked; expiry, supersession, single use and parallel redemption unchanged (T-A02/A03) |
| Reset single use, parallel redemption, expiry, supersession, replay (T-A02, T-A03) | Locally verified | `admin-access.test.js` |
| R05 step-up (current password) for username/email and new-order email; step-up attempt limit; other sessions revoked; reset links purged; notices to the old address; "password changed" notice (T-A14, T-A15) | Locally verified | `admin-access.test.js`; notices go through the configured transport (sink/allowlist outside production) |
| Logout-all, open sockets closed (B2.1, T-A13) | Locally verified | `admin-access.test.js` (4401) |
| Sessions: idle 1 h, absolute 6 h (owner decision 2026-10-25, replacing B2.1's 12 h / 7 d) | Locally verified | Both limits are checked at query time from `created_at` and `last_seen_at`, so sessions issued under the old 7-day expiry end at 6 h too; the cookie's `Max-Age` is 6 h. `auth.test.js` (59 min valid, 61 min idle 401; 5 h 59 min valid, 6 h 1 min 401 with a future stored expiry), `realtime.test.js` (an open socket closes 4401 at either limit; a new upgrade is refused) |
| Password-reset emails: at most 3 per Admin account per hour (owner decision 2026-10-25) | Locally verified | Counted under the Admin row lock (exact under parallel requests), keyed on the account whatever the address case; beyond it nothing is sent, the reply is unchanged, and a `password_reset_rate_limited` event (refused, with the Admin) feeds the failed sign-in signal. `admin-access.test.js` (sequential, 8 parallel, hour window) |
| The forgot-password reply is sent before the lookup and the email, so its timing never shows whether an address is the Admin's | Locally verified | Found in this review: the earlier route awaited the email send for a real address. A background failure is logged by class and code only. `admin-access.test.js` (reply while the email is held) |
| Sign-in and reset-request limits key IPv6 clients by /64 (IPv4 by address), like checkout and reset redemption | Locally verified | Found in this review: both keyed the exact address. `admin-access.test.js` |
| G3 browser pass for the Admin login without Access (2026-10-25, 40 checks) | Locally verified | Built app and real API on the test database, headless Chrome: `/admin` signed out shows the sign-in page with no loop; keyboard order and Enter; one generic error for a wrong password or unknown username; loading state; HttpOnly cookie; realtime opens; idle and absolute expiry return an open tab to sign-in with "Your session expired" and keep the page for the next sign-in; logout; forgot/reset flow, the neutral reply and the 3-per-hour cap; offline and API-unavailable messages; 429 message; 320–1440 px fit; no console errors and nothing secret in console or URLs. **Found and fixed:** a sign-in after an expired session landed on the Overview, not the open page (a second redirect raced the login page's own under React Router's transitions); `LoginPage.jsx` now has one redirect, source-tested in `frontend-auth.test.js` |
| R32: typed 4xx kept (415/400/413), no error log (T-F07) | Locally verified | `admin-access.test.js` |
| R13 slice: 5xx log carries error class and SQLSTATE, never the message (T-O01 Tier 1) | Locally verified | `auth-security.test.js` |
| Every Admin route × invalid sessions → 401 and no change (T-B01); every mutating route × bad Origin in production → 403 and no change (T-B02) | Locally verified | route tree enumerated from the live app |
| G2/G3: step-up dialog (Account, Store Details), "Sign out of all devices", 403/429/503 messages | Locally verified | G3 browser pass 2026-10-22 (47 checks: dialogs, focus, labels, toasts, fit 1440–320, no console errors); source tests; the generic 403/429 fallbacks are source-tested only |
| Zero Trust organization on the Free plan, team domain `specialfindslb.cloudflareaccess.com` | Provider-verified (owner, 2026-10-23) | The organization exists; its "Allow multi-factor authentication (MFA)" section exists on Free (Biometrics and Security key both off at creation). Independent MFA precedence: policy > application > organization; the App Launcher is exempt from the global requirement so authenticators can be enrolled |
| One-time PIN login, App Launcher policy (the owner's QA mailbox only, One-time PIN only), organization MFA with "Apply global MFA settings by default" | Provider-verified (owner, 2026-10-23) | Saved in the dashboard by the owner |
| MFA enrollment | Provider-verified (owner, 2026-10-23); **backup pending; provider-account MFA deferred by the owner 2026-10-27** | One authenticator: Face ID on the owner's iPhone (biometrics). **A second, backup authenticator must be enrolled before production launch** (owner decision); until then, losing the phone means an admin reset in the dashboard |
| Staging service token `special-finds-staging-harness` and Service Auth policy `Staging automation` (2026-10-24) | Provider-verified (owner); **disabled 2026-10-27** | Disabled by the owner; verified: the token's headers get 401 at staging. The staging secret `ACCESS_SERVICE_CLIENT_ID` still names it (an ID, not a credential); remove it with the next staging deploy. Before: the dashboard's shortest duration was 1 year, not the approved 7 days. **The owner deletes the token on 2026-10-31**, or as soon as staging verification no longer needs it (Service Tokens → delete; effective at once). Values only in `staging-service-token.env` outside the repository |
| Release base image pinned: `node:22-bookworm-slim@sha256:de170b39…f38d` (Node 22.23.4, the 2026-10-20 security release; image built 2026-10-21) | Locally verified | Both Dockerfile stages; test asserts the pin; staging dry run built on it |
| First WP1 staging deploy (2026-10-24 01:19 UTC, clean tree at `d9669a6`) | Provider-verified | Worker version `c3efe7cd` (the only version; owner requirement met); Container application `a0316323…` (new); image `sha256:35b3719a…` on the pinned base; custom domain `staging.specialfindslb.com`; instance in `vie02`. Secrets exactly `DATABASE_URL`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `ACCESS_ALLOWED_EMAILS`, `ACCESS_SERVICE_CLIENT_ID` (no `RESEND_API_KEY`), loaded from the owner's files through a temporary file deleted after the deploy |
| T-L01 (amended) and STAGING-IDENTITY smoke on the real host | Provider-verified (2026-10-24) | Bounded harness (one host, no redirects followed, 12–16 HTTP and 2 WS per run). Without the token: `/`, `/api/v1/health/live`, `/admin`, `/assets/…`, a forged `Cf-Access-Jwt-Assertion` and the realtime upgrade all 302 to the Access login. With the service token: live 200, readiness 200 (`database: ok`, so the runtime started as `sf_runtime` over verified TLS and passed its privilege check), `/` 200 with the staging CSP, `/api/v1/storefront` 200, `/api/v1/admin/orders` 401 (no app session), the realtime upgrade passes Access and the Worker and is refused by the app (401), a non-canonical API path 404, `/media/…` 404. **First run found** the token denied (403) because the `Staging automation` policy was not attached to the application; the owner attached it (MFA setting unchanged) |
| Staging behaviour pass (2026-10-24, run `QA-MVLRHFSG`, owner's signed-in harness window; synthetic data: `QA-` SKU, the owner's QA-inbox aliases, a synthetic image) | Provider-verified | 20/20:
- media upload into `special-finds-media-staging`, served from `staging-media` with immutable caching (T-G03 with the token probes);
- product save, activate, and archive-only once ordered (409 `product_ordered`, T-D04);
- checkout pause 503 `checkout_paused`, then resume (T-C09);
- three orders for one mailbox through +tag, case and Gmail-dot aliases, the fourth 429 `order_limit_reached` (T-C03);
- three live new-order events on the open Admin page;
- customer emails sent;
- bulk spam cancel: no email, reservations released (T-C07);
- failed sign-ins counted and alerted once (T-O02);
- no page errors.

EMAIL-SINK, read back as `sf_runtime`: every sent row has a `sink:` provider id and none has another provider; staging holds no Resend key. Security events match the run. The first run's failures were harness inputs: Store Details requires a support email, and checkout accepts only approved mainstream mail providers |
| Deleted media stays at its public URL until the edge cache drops it (2026-10-24) | Finding; runbook updated | Deleting a never-ordered product removed its object from R2 (bucket empty; a cache-busting request 404). The original URL still answered 200 from Cloudflare's cache (`cf-cache-status: HIT`, immutable one-year policy). Takedown procedure: PRODUCTION.md → Media → "Taking an image down" (delete, then purge the URL) |
| Production preparation (2026-10-24) | Locally verified; buckets provider-verified | **Buckets:**
- `special-finds-media-production`: empty, r2.dev off;
- `special-finds-backups`: empty, r2.dev off, lock rule `retain-35-days` on all prefixes.

**Code (`7fec27a`):**
- the production bootstrap pauses checkout (Docker test);
- non-production refuses both the new and the retained bucket;
- production ingress is the apex and www custom domains, and www redirects to the apex.

**No mock content:**
- the migrations seed only the empty `store_settings` row, and there are no seed scripts;
- the production bundle contains none of the mock catalogue's names;
- nothing imports `mock-storefront.js`: products, categories and brands come only from the API.

550/550 tests |
| Production database: the retained project reused (owner decision, 2026-10-25) | Provider-verified | **Target:** "Special finds" — project `wispy-glitter-52873473`, branch `production` (`br-lucky-bonus-bammoz3x`), endpoint `ep-bold-field-balnnwf0`, database `neondb`, Postgres 18.6, verified TLS. No consumers: no client sessions.

**Backup:** branch `pre-launch-backup-2026-10-25` (no expiry). Its nine-value fingerprint (tables, rows, a per-table data hash, migration records and checksums, columns, functions, triggers) matched production. Rollback point T0 is 2026-10-25 01:13:10 UTC.

**Rebuild:** the owner deleted and recreated `neondb`. The bootstrap's own baseline check found it empty. The standard production bootstrap (01:24:33 UTC) then gave:
- 22 migrations, every checksum equal to the committed files;
- the `production` marker;
- **checkout paused**;
- `sf_runtime` matching the privilege matrix, with its timeouts;
- a clean integrity check;
- rows only in `store_settings` (1, blank), `schema_migrations` (22) and `deployment_environment` (1).

**Runtime password:**
- Neon's console does not list SQL-created roles here, so a one-off script set it over the verified operator connection: 256-bit random, a bind parameter into a transaction-local setting, the file written first with `wx`.
- The role snapshot was unchanged.
- `production-runtime.env` holds one line for `sf_runtime`: direct host, `verify-full`, `channel_binding=require`.
- The runtime login and `db:verify-runtime` both **PASS**; as `sf_runtime`, checkout is paused, with 0 admins, orders, products and emails |
| Production R2 token (Object Read & Write, `special-finds-media-production` only; rolled by the owner 2026-10-25) | Provider-verified | Values only in the owner's `production-r2.env.txt`: 32- and 64-character hex, unquoted. Read-only probes (list and HEAD, nothing written):
- `special-finds-media-production`: 200, 0 objects (empty);
- `special-finds-media`: 403;
- `special-finds-media-staging`: 403;
- `special-finds-backups`: 403 |
| Production owner Admin (2026-10-25) | Provider-verified | Created by the owner with `admin:create` (hidden password input, operator file, production guard): one enabled Admin `khadija12` ("Khadija Eldor", `conan991199@gmail.com`); no sessions or reset links. 21 of 25 tables empty; rows only in `admins` (1), `store_settings` (1), `schema_migrations` (22) and `deployment_environment` (1). Checkout paused; `db:verify-runtime` PASS. Staging unchanged |
| Production Access application "Special Finds admin" (owner, 2026-10-25) | Configured by the owner; enforcement verified at deploy | **Configuration:**
- apex `specialfindslb.com`, paths `admin`, `admin/*`, `api/v1/admin`, `api/v1/admin/*`, `api/v1/auth`, `api/v1/auth/*`;
- 6-hour session;
- policy "Production Admin Owner": Allow `conan991199@gmail.com`;
- One-time PIN, global MFA enforcement on.

**Committed** (`wrangler.jsonc`): `ACCESS_TEAM_DOMAIN` `specialfindslb.cloudflareaccess.com`, `ACCESS_AUD` `f35b2a74…1a4a`. The production build passes `check-dist`.

**Route check:** the paths equal the Worker's own production gate (`/admin*` case-insensitive, `/api/v1/admin*`, `/api/v1/auth*`), and cover every Admin route:
- Admin pages, including login, forgot-password and reset-password, all under `/admin/*`;
- the reset link `/admin/reset-password?token=…`;
- the Admin APIs, media uploads and the realtime WebSocket `/api/v1/admin/realtime`;
- the auth API.

Public by design: the storefront API, health and static assets. The `components` preview exists only in development builds. A case variant such as `/ADMIN` may bypass Access path matching, but the Worker refuses it without an Access token (403).

**2026-10-25 owner decision:** the production Admin login no longer goes through Access (see the decisions table). The application and its "Production Admin Owner" policy stay configured for rollback until a separate review; the cutover adds a temporary Bypass policy (PRODUCTION.md) |
| Production release `4db1b7e` (Stage 1, 2026-10-25 14:55 UTC; owner-authorized; pushed to `origin/main` first) | Provider-verified | **Before:** Worker `342d3410`, image `sha256:794c03eb…` (rollback pair).

**Pre-deploy:**
- 21 of 21: Access challenged every Admin path and the realtime upgrade with the production application's AUD `f35b2a74…`;
- checkout paused, store empty.

**Deploy:** `npx wrangler deploy` from the clean checkout. Worker `dfa51e98-b6c2-4643-abe6-4629019ac733`; image `sha256:1206b390…` (the digest staging verified); application `a03006d8` version 2, `vie06`.

**Post-deploy, 21 of 21:**
- Access still enforced;
- health and database ok;
- checkout paused;
- www 301;
- `POST /graphql` 405 (was 500);
- production React bundle (466 KB, was 714 KB) without the preview page or the Security card.

Manifest `release-manifest-production-dfa51e98.json`. Staging had run the same release first: Worker `b33aadb2`; 37 of 37 unauthenticated checks; realtime retest passed on `8e198aea` |
| Production Admin sign-in without Access (Stage 2, owner, 2026-10-25 before 15:05 UTC) | Provider-verified | The owner added the temporary Bypass policy to "Special Finds admin" and signed in at `/admin` with no PIN or MFA.

**Unauthenticated, 37 of 37:**
- Admin and auth APIs 401 JSON, no-store;
- forged Access headers and a made-up session cookie refused;
- checkout resume refused (401);
- sign-in without the site Origin 403;
- realtime 401 (403 from a foreign Origin);
- storefront public and empty, checkout paused;
- every staging path and its realtime still challenged by the staging application (AUD `2a65585f…`).

**Database:**
- `db:verify-runtime` PASS;
- read-only snapshot: production marker, checkout paused, 0 orders, products, categories, brands and emails, one Admin;
- the owner's new session stored with a 6.00 h lifetime; no session from before the cutover.

**Signed in (test window), 31 of 31:**
- Overview without the Security section, the agreed cards, no request to `/api/v1/admin/security`;
- `__Host-sf_admin` HttpOnly, Secure, Strict, 6 h; no Access cookie;
- Admin APIs 200; realtime open through navigation; no console errors at 1440–390 px;
- after sign-out 401, the replayed cookie refused, the socket closed with 4401.

**Not shown live on production:** a new-order event (no orders allowed; shown on staging) and the 1 h idle expiry in real time (tests).

**Monitoring:** Bypassed Admin traffic is not in the Access logs. Sign-ins are seen through the failed sign-in alert email and `security_events` (SQL) |
| Credential exposure during the production work (2026-10-25) | Remediated | A diagnostic command of mine printed about 14 characters of the newly reset production `neondb_owner` password (no host) into the session. It went no further than the chat and the local transcript.
- The owner reset that password again.
- The backup branch's copy was left untouched by owner decision: its endpoint host was never displayed.
- Since then, credential files are read only through URL parsing, printing allowlisted fields (host, database, user, `sslmode`, booleans and lengths) |
| Restore fence on staging (launch checklist, 2026-10-24) | Provider-verified | **Fence up** (`--var MAINTENANCE_MODE:on --var EMAIL_DELIVERY:disabled`):
- liveness `maintenance: true` within 4 s;
- readiness, storefront and Admin APIs 503 `maintenance`;
- realtime upgrade 503;
- static pages 200.

**Fence down:** one request failed during the object reset (1101); open again in 15 s, readiness `database: ok`, Admin 401 |
| Staging Access application, AUD; login needs the email PIN and MFA (B1.2, B1.4; T-L04–L06) | Provider-verified (owner, 2026-10-24) | In a private window: Access page with One-time PIN only, PIN to the owner's QA inbox, then the MFA prompt (Face ID through the phone passkey flow), then the storefront and the Admin sign-in page. Access log: the staging application, the owner's email, Allowed (01:37:56 UTC). Earlier machine attempts without the attached policy were Blocked |
| T-N01 constrained-container burst | Deferred to WP8 | Burst testing runs only inside the owner-approved WP8 limits. Exposure: on staging, login and reset sit behind Cloudflare Access; on production, after the 2026-10-25 cutover, they are public, limited per client (/64) and per account, with the reset reply sent before any work and at most 3 reset emails per Admin per hour; reset tokens are checked before hashing. The release image builds (2026-10-23) |

## WP3 — Checkout and email abuse

| Requirement | Status | Evidence / blocker |
|---|---|---|
| Attempt limits per IPv4 / IPv6 /64 (10 per 10 min, every attempt counts) and a global ceiling (60 per 10 min), before body parsing and any database work; `Retry-After`; one event per window (T-C05) | Locally verified | `checkout-abuse.test.js` (refused while the Product row is locked elsewhere) |
| ≤3 Orders per mailbox and per phone in 24 h, advisory-locked so concurrent checkouts count exactly; the mailbox key ignores case, `+tags` and Gmail dots (022) (T-C03) | Locally verified | `checkout-abuse.test.js` (6 concurrent → 3 placed) |
| Review fix 4: an identical retry that waited on the contact lock re-checks its checkout key before the cap, so it replays instead of getting 429; payload binding, lock order, stock and email uniqueness kept | Locally verified | `checkout-abuse.test.js` (4 concurrent identical third Orders held at the contact lock: one Order, one reservation, one email per type, same confirmation; a distinct fourth still 429; tampered replay 409), mutation-checked |
| ≤20 lines, ≤5 units per line in the API; cart and steppers capped to match (T-C02) | Locally verified (API and G3 UI) | `checkout-abuse.test.js`; storefront source tests |
| Kill switch: Admin pause/resume (audited), 503 `checkout_paused`. **The Admin control (Store Details Checkout card) was removed by owner decision 2026-10-27**: the API and the 503 stay, and the operator pauses with SQL (PRODUCTION.md → Checkout pause and resume). **Production checkout resumed 2026-10-27 02:10:55 UTC** by owner authorization, operator SQL after the production-marker check; verified in the database and the storefront API (PRODUCTION.md → Operator log). Before the removal, production checkout was resumed through that card on 2026-10-27 00:48:45 UTC (khadija12, the owner's usual network); its resume button needed no confirmation; placed Orders still replay; storefront notice and disabled Place Order (T-C09) | Locally verified (API and G3 UI) | `checkout-abuse.test.js` |
| Cancel as spam, single and bulk (≤100, all-or-nothing, Pending only): releases the reservation, no customer email, one audit event per Order (D10, T-C07) | Locally verified (API and G3 UI) | `checkout-abuse.test.js` |
| Customer-email budget 200 / 24 h: further customer emails held (Admin email never), event + one alert per window (T-C10) | Locally verified | `checkout-abuse.test.js` |
| Minimized customer templates v2: no customer-entered text (D11, T-C11) | Locally verified | `email-outbox.test.js` |
| Outbox: row-unique random keys (T-I07); unsent rows expire after 24 h, never sent (T-I05); operator `email:list/hold/release/cancel`, audited (T-I06) | Locally verified | `email-outbox.test.js`, `checkout-abuse.test.js` |
| COD only: Whish recording refused (409, nothing written); Admin action, dialog and filter removed; historical Whish data still shown (D24) | Locally verified (API and G3 UI) | `orders-api`, `production`, `realtime` tests |
| Archive-only once ordered: delete → 409 `product_ordered`, nothing changes; the editor offers Archive (D26, T-D04) | Locally verified (API and G3 UI) | `products-api`, `orders-api` tests |
| G3 browser pass of the WP3 screens (Orders bulk and single spam cancel incl. the moved-on race, kill switch both sides, cart caps, archive offer, no Whish) | Locally verified | G3 browser pass 2026-10-22 (47 checks: dialogs, focus, labels, toasts, fit 1440–320, no console errors) |

## WP4 — Database permissions and data bounds

| Requirement | Status | Evidence / blocker |
|---|---|---|
| Runtime/operator split extended to production (R10 rule triggered by WP0: the inspected role owns every table): production requires a bootstrapped, `production`-marked database and verifies the runtime role at startup; `db:migrate` reconciles and verifies in staging and production | Locally verified | `staging-bootstrap.test.js` (production bootstrap), `staging-runtime-role.test.js` (real `server/server.js` refuses an unbootstrapped database, starts on a bootstrapped one as `sf_runtime`) |
| Role-level `statement_timeout` 15s, `lock_timeout` 5s, `idle_in_transaction_session_timeout` 60s, applied by bootstrap/migrate, verified exactly (no other setting, no per-database override) (T-D06 timeout) | Locally verified | drift cases; a slow query and a lock wait end with 57014 / 55P03 under the role setting |
| TLS: staging and production refuse a remote database connection that is not TLS with a verified certificate (R19) | Provider-verified on Neon (2026-10-23) | **Found at WP1-B:** the old startup check read the server's `pg_stat_ssl`, which is `false` on Neon (its proxy terminates TLS) although the client socket was TLS 1.3 with a verified Let's Encrypt certificate for the endpoint. It would have refused to start staging and production. Now the per-connection guard checks this side of the socket before any statement, in every tool and the runtime (`safety.test.js`, mutation-checked); the real guard passes against the staging endpoint (commit `0c2a9b5`) |
| Staging Neon project `special-finds-staging` (Free, AWS Frankfurt, Postgres 18.6), direct endpoint `ep-muddy-firefly-b9krbmks.c-7.eu-central-1.aws.neon.tech`, database `neondb` | Provider-verified (2026-10-23) | Created by the owner; empty (0 relations in `public`); operator connection string only in a file outside the repository; `DATABASE_ALLOWED_HOSTS` set to that endpoint |
| Staging bootstrap (owner terminal, 2026-10-24 00:30 UTC) | Provider-verified | Read back as the operator: 22 migrations (through 022), every recorded checksum equal to the committed file; marker `staging`; `sf_runtime` LOGIN with no SUPERUSER, CREATEROLE or CREATEDB; 25 tables |
| Runtime password on Neon (2026-10-24) | Provider-verified | **Found:** Neon refuses psql's `\password` (pre-hashed), and its console resets only a role that already has one. Fixed procedure (PRODUCTION.md "The runtime password"): the operator sets a server-generated throwaway password (`DO … format('ALTER ROLE … PASSWORD %L', gen_random_uuid()…)`), then resets it in the Neon console. On staging: target, marker and TLS checked first; attributes, settings, membership and the 70 table grants were identical before and after; the final password exists only in the owner's password manager and `staging-runtime.env` outside the repository |
| B8 runtime-role acceptance, real LOGIN role (`db:verify-runtime`) | Provider-verified (2026-10-24) | PASS against staging: identity `sf_runtime` on `neondb`, marker `staging`, matrix exact, `SET ROLE neondb_owner` and `SET SESSION AUTHORIZATION` refused (42501), every write probe refused. **Found:** Neon's own guard refuses `SET ROLE neon_superuser` with XX000 ("It is not allowed to change role to neon_superuser") before PostgreSQL's check. The check now accepts exactly that refusal (unit test; any other XX000 still fails); non-membership is covered by the matrix |
| R15 search bounded: at most 5 distinct terms, 100 characters | Locally verified | storefront product tests (full suite) |
| Operator SQL equivalents for the role settings | Implemented (documentation) | `server/PRODUCTION.md` → Database roles and timeouts |

## WP5 — Edge and provider hardening (code side)

| Requirement | Status | Evidence / blocker |
|---|---|---|
| CSP `base-uri 'none'` (R18) | Locally verified | headers test (exact hash) |
| `preview_urls:false` both environments; production `workers_dev:false` | Locally verified | config tests |
| Worker + Container logs on, Worker invocation logs off (R16, B6.4) | Locally verified (config) | config tests; `wrangler deploy --dry-run` parsed it (then refused at the Access check, as designed) |
| Non-GET requests outside the API (2026-10-25: scanner POSTs to `/graphql`, `/graphql/api` ended in a Worker exception, 500, in production's tail) | Locally verified fix | Cause: the asset lookup consumed the body, then the `index.html` fallback was built from the used request. Now a no-store 405 (`Allow: GET, HEAD`) before the lookup, after every gate (www redirect, API 404, staging Access, Admin host). `cloudflare-deployment.test.js`: the test binding consumes bodies as Cloudflare's does and reproduces the exception without the fix |
| Production frontend is a production bundle (found 2026-10-25: every Wrangler deploy, the live production version included, shipped a development bundle with the dev-only components preview) | Locally verified fix; live until the next deploy | Wrangler loads `.env` (the local API's, `NODE_ENV=development`) into the build command's environment, and Vite takes `NODE_ENV` over the mode. Live `index-Cl8Eih8_.js`: 714 KB, references `ComponentPreviewPage`. Fix: the build plugin sets `NODE_ENV=production`; `wrangler deploy --dry-run` now builds `index-DQ4WL4rf.js` (466 KB, no preview chunk), staging likewise. `check-dist` refuses a development bundle (checked against a real one) |
| Zone minimum TLS 1.2 (owner, 2026-10-27) | Provider-verified | TLS 1.0 and 1.1 refused, 1.2 and 1.3 accepted on the apex, `www` and `media` |
| HSTS stage 1 with No-Sniff (owner, 2026-10-27) | Provider-verified | `max-age=2592000` without includeSubDomains or preload on all three hosts; `nosniff` on HTML, static files and the API. Next stage (longer max-age, subdomains, preload) after the one-month trial |
| Media `nosniff` | **Open** | `media.specialfindslb.com` sends HSTS but no `X-Content-Type-Options`: the zone's No-Sniff option does not reach R2 custom-domain responses. Fix: Transform Rule → Response Header, hostname equals `media.specialfindslb.com`, set `X-Content-Type-Options: nosniff` (owner, dashboard) |
| www redirects to the apex for every path (found 2026-10-27) | **Open** | `www/`, `www/?…`, `www/favicon.ico` and `www/assets/…` answer 200 with the file. Static Assets serves files in `dist` without running the Worker (`run_worker_first` covers only `/api` and `/media`), so the Worker's www redirect sees only other paths (those 301 correctly). Present since the production routes were attached; low impact (duplicate content). Fix: a zone Redirect Rule, `www.specialfindslb.com` → `https://specialfindslb.com`, 301, path and query kept (owner, dashboard). `npm run check:public` now checks these paths |
| Web Analytics beacon and the CSP (found 2026-10-27) | **Open** | Cloudflare's Web Analytics automatic setup injects `static.cloudflareinsights.com/beacon.min.js` into HTML for browsers; the CSP (`script-src 'self'`) blocks it, so the browser logs a violation and analytics records nothing. Recommended: turn automatic setup off (dashboard, nothing lost). Alternative: allow `https://static.cloudflareinsights.com` (script) and `https://cloudflareinsights.com` (connect) in `cloudflare/headers.js`, a release |
| DMARC/SPF/DKIM (owner, 2026-10-27) | Provider-verified | Authoritative DNS: `_dmarc` `v=DMARC1; p=none`; Resend DKIM and SPF (`send.`) present. Raise to `quarantine` after reviewing reports |
| r2.dev off, bucket-scoped tokens | Provider-verified | Five active tokens, each listing only its own bucket (2026-10-27); old staging token revoked |
| Account MFA (Cloudflare, GitHub, Neon, Resend, registrar), registrar lock | Deferred | Owner decision 2026-10-27; the largest remaining account-takeover risk |
| Public checks in the repository (2026-10-27) | Locally verified (run against production) | `npm run check:public` (`cloudflare/check-public.js`), 44 unauthenticated checks, exit 1 on any FAIL. First run 38/44: the 6 failures are exactly the three open rows above (www root, query, favicon and main script; media `nosniff`; injected beacon) |

## WP6 — Minimum detection

| Requirement | Status | Evidence / blocker |
|---|---|---|
| Append-only `security_events` (no secrets/PII), events for sign-in, logout(-all), resets, step-up, account/notification-email/store-details changes, notice failures | Locally verified | `admin-access.test.js` |
| Failed sign-in signal (>10/h) → one alert email to every enabled Admin + alert event per window, concurrency-safe (T-O02 in-app part) | Locally verified | `admin-access.test.js` T-O02 |
| Admin security card (signals vs thresholds, latest events). **Removed from the Overview by owner decision 2026-10-25** (it was not in the agreed Overview cards); signals, events and alert emails unchanged; `GET /api/v1/admin/security` kept (T-O02), unused by the UI; events are reviewed in SQL (PRODUCTION.md → Detection and alerts) | Removed (UI); API locally verified | API test (T-O02); G3 browser pass 2026-10-22 (47 checks: dialogs, focus, labels, toasts, fit 1440–320, no console errors) |
| Log scope: no access log; event names, request ids and error classes only; Worker invocation logs off; `security_events` without customer data; runbook for alerts and provider signals | Locally verified (code); Implemented (runbook) | T-O01, outbox log test; `server/PRODUCTION.md` → Detection and alerts |
| Checkout-limit signal (20/h) counts every refused attempt (review fix 5): attempt-limit refusals through a bounded in-memory tally (per-minute buckets, no database write per refusal; database checks at the threshold or at most once a minute), cap refusals through their events; the deduplicated event stays for logging only. Email-delivery signal (any failure, expiry, hour-long delay or budget hold) → alert email; card shows the same count | Locally verified (API and G3 UI) | `checkout-abuse.test.js`: 50 real refusals from one client, alert at the 20th, exactly one alert email, card count 50, one logged event; mutation-checked. Limit: per process, reset on restart (single instance) |
| 5xx rate, Neon spend, Access/MFA logs, integrity SQL (provider/manual signals) | Blocked | Provider dashboards; runbook in the docs pass |

## WP7 — Recoverability

| Requirement | Status | Evidence / blocker |
|---|---|---|
| Consistent encrypted backup: manifest facts and `pg_dump -Fc` read one exported snapshot; `pg_restore --list`; SHA-256 of dump and archive; `age` to public recipients (no decryption key on the runner); no customer data in the manifest | Locally verified | `npm run drill:restore` evidence 2026-10-22 |
| Restore only into a new, empty database; refuses the source, a non-empty target, a tampered archive and the wrong key; row counts compared with the manifest; credentials via PG* variables, never argv | Locally verified | drill refusals; `recovery.test.js` |
| Review fix 3 (with the follow-up of 2026-10-23): the encrypt/decrypt filter gives each pipeline its own failure handler. The first failure on either side destroys every stream (no pipeline waits on its blocked companion) and stops the child at once, then forcibly after a grace period; the wait is bounded even if the child never exits. Partial output is removed and a RecoveryError thrown through normal cleanup. An existing output is refused before the child starts and is never overwritten or removed | Locally verified | `recovery.test.js`: success, early exit / EPIPE, failure midway, unwritable output, existing output, missing tool, restore cleanup, and two stalled-child cases (a child alive and deaf to SIGTERM that never reads a 16 MiB input; output uncreatable, or input failing while partial output exists): bounded (< 5 s), child terminated, nothing unhandled, nothing left. Mutation-checked: on the previous filter both stalled cases hang until the 20 s test timeout |
| Post-restore quarantine (sessions, reset links, outbox held, checkout paused, audit event, migration head, integrity SQL) (T-K05) | Locally verified | `recovery.test.js`, drill |
| Restore fence on Cloudflare (rehearsal, disposable Worker running the real Worker entry and `BackendContainer`, dummy credentials, 2026-10-23) | Provider-verified (rehearsal); staging pending | The Worker fenced the API within seconds, and no API request passed in any fenced window. **Gap found:** a variable or secret change never reached the running Container. Durable Objects took the new version deferred, up to 5 minutes, and an unfenced instance answered the liveness probe through a whole 4-minute fence. **Fix** (`cloudflare/worker.js`): the object stores a hash of its start configuration, and a stale object resets on the Worker's next request and stops the old instance. Fence up with an open socket took 11 s, fence down 15 s, and a credential change 16 s. A code-only deploy kept the instance. Source assertion in `cloudflare-deployment.test.js`; runbook corrected (`containers instances` is no evidence) |
| Staging sleep verified on Cloudflare (2026-10-24) | Provider-verified | **Gap found and fixed:** the first idle run never stopped (31 minutes and counting). Lifecycle logs (`343b304`) showed Cloudflare resetting the Container's Durable Object without a deploy, with the library restarting the idle timer on each reset. Fix `d88d527`: the deadline is kept across resets.

Verified:
- stops exactly 15 minutes after the last request (03:46:06, about 04:02:50, 04:21:08), the last across a reset with the deadline carried over (alarm after the reset: 180 s left, not 899);
- cold start 2.9–3.5 s;
- a hidden Admin tab sends 0 requests, and restoring it reconnects realtime in 3.8 s;
- after a restart: order 201, a live event on the reconnected socket, customer email sent (sink), the login limiter reset (in memory, documented), the alert window kept in the database;
- the release image exits on SIGTERM in 0.5 s (local Docker).

Email retries across a stop are covered by the local "sleep cycle" test, since the sink cannot fail. One deploy rebuilt the image with a new digest although no server file changed, so it rolled out a new Container; release identity records the digest each deploy |
| Staging sleeps after 15 idle minutes (owner-approved 2026-10-23, conditional on tests) | Locally verified; staging verified (row above) | `production.test.js` "sleep cycle", mutation-checked: an email retry that falls due while stopped is sent at the next start without a request, using the same key; the failed sign-in alert is not repeated after the restart; the realtime socket closes with 1001 at the stop, and the Admin session works again after it. Owed on staging: idle sleep, cold start, a visible Admin tab keeping it awake, alerts and held/released email |
| Review fix 2: restore fence outside the database. With `MAINTENANCE_MODE=on` the Worker answers every API request and upgrade with 503 before the Container, except the liveness probe; the Container starts with no database connection, dispatcher or realtime. Procedure: fence up, verify, restore, quarantine, then fence down in steps | Locally verified; Cloudflare behaviour rehearsed (row above) | Worker unit test; fenced-runtime test (unreachable database); drill rehearsal: snapshot with checkout open, a valid old session and 6 pending emails; old instance stopped (socket 1001); 165 probe rounds with no leak and no runtime connection to the restored database until quarantine finished; afterwards old session 401, checkout paused, nothing sent. Counterfactual without the fence: old session 200, new Order 201, 6 emails sent. Rollout, socket and `--var` behaviour on Cloudflare are still to verify on staging |
| Integrity SQL: one definition (`server/recovery/integrity.sql`) for the runbook, post-restore, the drill and WP8, now including protecting triggers and held/expired email | Locally verified | `recovery.test.js` (clean after real flows; names every planted violation) |
| Media backup (incremental, never deletes) and verify against the manifest (T-K04) | Locally verified | `recovery.test.js`, drill (served from the copy after restore) |
| Restore drill T-K01: Docker PostgreSQL 18.4, bootstrapped staging source, age 1.2.1, dispatcher fenced, app smoke as `sf_runtime` | Locally verified | recovery work ≈ 2.5 s for the small fixture; 15 checks + 3 refusals pass; no email sent |
| Release manifest (commit, migrations by hash, config hashes, Worker version and image from the deploy) | Locally verified | `recovery.test.js` |
| Container image rollback independent of the Worker (2026-10-25) | Checked read-only; not rehearsed live | `wrangler rollback` leaves the Container application alone (Cloudflare: connected resources are not changed by a rollback; only `wrangler deploy` rolls out an image). Live image `special-finds-backendcontainer@sha256:794c03eb…30a7` (application `a03006d8…`, version 1), pushed as tag `342d3410`; the registry resolves the tag to that digest. Wrangler deploys a registry reference without building. Procedure: PRODUCTION.md → Release rollback |
| First production backup, R2 copy and restore drill (2026-10-25) | Provider-verified | `special-finds-2026-10-25T15-39-22-278Z.dump.age` (age, existing key) and manifest. Checksums, no plaintext, in-memory decryption and `pg_restore --list` (266 entries) verified. Copied to `special-finds-backups/db/` with no replacement allowed; the `retain-35-days` lock refused rewrite and deletion (409, a sentinel object). The bucket token is refused on the media buckets (403). Restored from the R2 copy into a new empty database on a temporary branch: hashes and 25 row counts matched; migrate applied 0 and re-granted; post-restore quarantine and integrity passed; about 10 s of operator steps (RTO 4 h). Branch and credentials deleted by the owner. Still open: the daily schedule (see the recommendation in PRODUCTION.md once approved) |
| Production release `e753b40` (favicon, 2026-10-27; owner-authorized) | Provider-verified | Worker `38d2257c-9487-45a2-b159-6103d98b968d`; image `sha256:62e355a1…` (new digest only from the register document); application version 3. 37 of 37 public checks; the favicon set loaded byte-identical on `/` and `/admin/login`. Rollback: `dfa51e98` / `sha256:1206b390…` |
| Production release `ce031b0` (Checkout card removed, 2026-10-27; owner-authorized) | Provider-verified | Checkout re-paused by the owner first (00:58:00 UTC; API and database confirmed). Worker `de8200e8-a42a-4f57-b142-62092e4c4332`; image `sha256:b74ddc44…`; application version 4. 37 of 37 public checks; checkout paused; the live Admin code has no checkout control. Rollback: `38d2257c` / `sha256:62e355a1…` (brings the card back) |
| Read-only verification after the owner's edge and credential changes (2026-10-27 01:35 UTC) | Provider-verified | Readiness `database: ok`; Worker `de8200e8` at 100%; `checkout_paused = true`, unchanged since the owner's 00:58:00 UTC pause; lock `retain-35-days` enabled; both backups present. Edge and credential results in the WP5 rows and the credential table |
| Runbook: RPO/RTO, keys, daily backup, fence outside the database, restore paths, post-restore steps, media policy | Implemented (documentation) | `server/PRODUCTION.md` → Recovery; commands exercised by the drill |
| Backup bucket, lock and token; first real backup; a timed restore into a new Neon database; daily automation | Provider-verified (2026-10-27) | Rows above; GitHub Actions run #4 (2026-10-27 00:37 UTC) in `special-finds-backups`; lock `retain-35-days` enabled; second copy of the age key made by the owner. Schedule active: the first 05:45 UTC check and 23:15 UTC backup on 2026-10-27 are still to be observed |
| 7-day Neon history window | Deferred | Owner decision 2026-10-23 (Free plan). Coverage today: up to 6 h and 1 GB of changes, plus the daily encrypted archive (24 h RPO) |

## Owner decisions recorded 2026-10-22 and 2026-10-23

| ID | Decision |
|---|---|
| D01 / B5.1 | Proposed caps: per IPv4 or IPv6 /64 10 checkout attempts / 10 min (every attempt counts); global 60 / 10 min; ≤3 orders per customer email and ≤3 per phone / 24 h; ≤20 lines; ≤5 units per line; customer-email budget 200 / 24 h, then held + alert (Admin new-order email never held) |
| D10 | Cancel-as-spam (no customer email, audited), single and bulk, with confirmation |
| D11 / B5.2 | Minimize: no customer-entered text in customer emails |
| D24 | **COD only**: the server refuses manual Whish recording; the Admin hides it |
| D25 | Keep no reservation expiry |
| D26 / D12 | **Archive-only once ever ordered**: a product in any order can never be hard-deleted |
| B2.1 | Sessions 12 h idle / 7 d absolute (kept). **Replaced 2026-10-25:** 1 h idle / 6 h absolute |
| D23 | Path-based Access on the apex + Worker checks (kept). **Replaced on production 2026-10-25**, see below |
| Admin login (2026-10-25) | **Production `/admin` opens the app's own sign-in directly**: username and password, no Cloudflare PIN, MFA or Access screen. Sessions 1 h idle / 6 h absolute; at most 3 reset emails per Admin per hour; existing protections kept (rate limits, generic errors, step-up, logout-all, Origin checks, secure cookie). Turnstile deferred. Staging keeps Access. Cutover is controlled and reversible: the Worker first, then a temporary Bypass policy on the production Access application; retiring that application and the production `ACCESS_*` settings needs a separate review |
| Launch (2026-10-24) | **WP8 and optional security work paused; the full pentest is deferred.** Proceed to a clean public launch:
- a fresh production database and an empty media bucket;
- no mock or test data;
- the Admin behind Access with MFA (replaced 2026-10-25 by the Admin login decision below);
- the storefront published with checkout paused until the production checks and the backup/recovery verification pass |
| D27 (2026-10-23) | **Neon stays on the Free plan**; no paid upgrade or new spending. The 7-day history target is deferred; independent encrypted backups, isolation and restore verification remain requirements |
| D1/D2 (2026-10-23) | Staging hosts `staging.specialfindslb.com` (whole host behind Access) and `staging-media.specialfindslb.com` (public, synthetic images only) |
| D4 (2026-10-23) | One staging Access identity: the owner's QA mailbox (the address is kept out of Git; it goes into `ACCESS_ALLOWED_EMAILS` and the Access policy) |
| D5 (2026-10-23) | One staging-only service token, expiring after 7 days |
| D6 (2026-10-23) | Monitored budget: **$10 a month on top of the existing $5 Workers Paid plan**. Not a billing cap: usage is checked, and work pauses before the projection passes it. Neon and Zero Trust stay on their Free plans |
| D7 (2026-10-23) | Retire the old staging Container application after a disposable rehearsal proves that its Worker cannot start a Container with the old credentials (rehearsed and done 2026-10-23, see WP1) |
| D28 (2026-10-23) | Backups to `C:\Users\DELL\SpecialFindsBackups` on the owner's machine, copied to a separate R2 backup bucket with a 35-day lock rule; age key generated offline by the owner, private key outside Git and never pasted into chat |
| Staging sleep (2026-10-23) | Staging's Container may sleep after 15 idle minutes, provided email retries, alerts, realtime and restart behaviour are tested (see WP7) |
