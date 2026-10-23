# Production operations

Special Finds production is prepared for Cloudflare but has not been deployed. A staging Worker and Container built before WP1 are still deployed, with public ingress disabled (Step 0, 2026-10-21); the WP1 staging configuration described under [Staging](#staging-wp1) is not deployed yet. The apex and `www` domains, DNS, production routes, production Worker, and production secrets remain intentionally untouched until the full audit and final security sweep are complete.

## Architecture

```text
Browser -> Cloudflare Worker Static Assets -> Vite dist
        -> /api/* -> one named Cloudflare Container -> Node/Express
        -> media.specialfindslb.com -> Cloudflare R2

Express -> Neon PostgreSQL (Frankfurt)
        -> Cloudflare R2 S3 API
        -> Resend
```

The Worker in `cloudflare/worker.js` is only a deployment adapter. Express remains authoritative for REST behavior, authentication/session cookies, Origin checks, Orders, Checkout, COD, Whish, Inventory, email, media uploads, health, and realtime authorization.

| Path | Destination | Cache/behavior |
| --- | --- | --- |
| `/api` and `/api/*` | the single named Express Container | Response returned unchanged; existing API `no-store` remains authoritative. |
| `/api/v1/admin/realtime` | the same Container through its WebSocket-capable `fetch()` | Express performs all session, Origin, authorization, heartbeat, and backpressure checks. |
| `/assets/*` | Cloudflare Static Assets from Vite `dist` | Hashed files: one year, immutable. |
| `/media` and `/media/*` | explicit 404 at the Worker | Never SPA HTML. Production media uses the R2 custom domain directly. |
| other paths | Cloudflare Static Assets | Existing asset if present, otherwise `index.html` SPA fallback with revalidation. |

`wrangler.jsonc` has no route or custom domain and disables `workers.dev`. It declares one `BackendContainer` maximum and routes every request to the stable `primary` instance. This is deliberate: login and Track Order limits are in-process, as are the realtime registry and email dispatcher. Do not raise `max_instances` or choose multiple Container names until rate limiting uses shared storage and the other process-local behavior has been reviewed. This is an initial deployment constraint, not the permanent scaling design.

The Container stays active between requests so the email outbox dispatcher can retry. Cloudflare can still restart it; the existing database claim/lease behavior and graceful shutdown remain authoritative.

### Placement and database distance

Containers start "nearest to the request with a pre-fetched image" unless constrained, and every API request makes one or more sequential round trips to Neon in Frankfurt. Staging first ran in `ewr17` (Newark): ~85 ms per query and ~800 ms for `/api/v1/storefront` from Beirut. Both environments now set `"constraints": { "regions": ["EEUR"] }`. Staging measured `txl01` (Berlin, ~13 ms per query); `WEUR` gave `dub03` (Dublin, ~25 ms). After every deploy, check the location and keep it in Europe:

```powershell
npx wrangler containers list                     # application id
npx wrangler containers instances <application-id>   # LOCATION column
```

A deploy replaces the running instance; requests during that swap can wait several seconds.

### Neon Free compute hours

Neon Free allows 100 CU-hours a month per project (about 400 hours of 0.25 CU) and suspends that project's compute for the rest of the month when they run out; separate staging and production projects each have their own allowance. Neon scales to zero only after 5 minutes with no queries; idle pooled connections do not keep it awake. Therefore:

- the email dispatcher has no fixed poll: it queries at start, when an Order enqueues email, and when a retry or lease is next due;
- the pool keeps idle connections for 4 minutes (a new TLS connection costs ~5 round trips) and closes them before Neon suspends;
- a visible Admin tab re-checks its session every 30 s over the realtime socket and keeps the compute awake; a hidden tab closes its socket. Close Admin tabs that are not in use.

The first request after 5 idle minutes waits for Neon to resume (a few hundred milliseconds). Check Neon's Usage page weekly after launch. Neon stays on Free (owner decision 2026-10-23): if usage nears the allowance, the owner decides; no paid plan or spending is approved.

### Business days

Revenue days, period filters and "today" are Beirut days, computed explicitly in SQL (`Asia/Beirut`). Neon sessions run in GMT; local PostgreSQL may not.

## Image and lifecycle

The production `Dockerfile` uses Node 22 on Debian slim, installs the lockfile's production dependencies with `npm ci --omit=dev`, copies only backend runtime code, and runs as the image's unprivileged `node` user. Its exec-form command is `node server/server.js`, the command behind `npm start`, so SIGTERM reaches Node directly. It does not include `dist`, local media, environment files, tests, or a test database, and it never runs migrations on boot.

The Container binding targets port 3000 and probes `/api/v1/health/live`. Express listens on the supplied `PORT` without a localhost bind. `/api/v1/health/live` checks the process; `/api/v1/health` checks PostgreSQL readiness. On SIGTERM, the existing runtime stops realtime upgrades/sockets, waits for an in-flight email send, drains HTTP (up to 10 seconds), and closes the PostgreSQL pool.

Run migrations separately before a release takes traffic:

```powershell
npm run db:migrate
```

A successful rerun must report zero applied migrations.

## Runtime configuration

Committed non-secret Worker variables are:

```text
NODE_ENV=production
DEPLOY_ENV=production
APP_ORIGIN=https://specialfindslb.com
MEDIA_STORAGE=r2
R2_BUCKET_NAME=special-finds-media
R2_PUBLIC_BASE_URL=https://media.specialfindslb.com
EMAIL_DELIVERY=resend
RESEND_FROM_EMAIL=orders@specialfindslb.com
RESEND_FROM_NAME=Special Finds
```

Install these runtime-only values through Cloudflare secret management later; never add values to Git or a `VITE_*` variable:

```text
DATABASE_URL
R2_ACCOUNT_ID
R2_ACCESS_KEY_ID
R2_SECRET_ACCESS_KEY
RESEND_API_KEY
```

The Worker passes only the explicit contract (`cloudflare/router.js` `containerEnvironment`) plus `PORT=3000` to the Container: the values above, `RESEND_*` only when `EMAIL_DELIVERY=resend`, `EMAIL_RECIPIENT_ALLOWLIST` when set, and staging's `DATABASE_ALLOWED_HOSTS`. It never passes `TEST_DATABASE_URL`, Access settings or arbitrary Worker environment values. `DATABASE_URL` remains a normal Neon PostgreSQL TLS URL and the app retains its own `pg` pool; Hyperdrive is not configured. R2 remains the existing server-side S3 adapter. Resend remains the existing outbox transport, and no browser receives either service's credentials.

### TRUST_PROXY and client IP

`TRUST_PROXY=1` was verified on the deployed staging Worker and Container on 2026-10-11. The privacy-safe diagnostic observed one Worker-created forwarded address, one Express `req.ips` entry, `req.ip` resolving to that forwarded identity, and a different Container socket address. Normal traffic and separate client attempts to supply `X-Forwarded-For` and `Forwarded` produced the same structure. The temporary diagnostic was removed after measurement.

At the edge, the Worker deletes incoming `Forwarded` and `X-Forwarded-For`. It then creates a one-address `X-Forwarded-For` value only from Cloudflare's edge-owned `CF-Connecting-IP`; if that header is absent, it sends no forwarding identity. Express therefore trusts exactly the one Worker-to-Container proxy hop. A browser-supplied forwarding chain cannot become the login or Track Order rate-limit identity. Configuration still accepts only integer hop counts from 0 through 5; never use `true`.

Attaching `specialfindslb.com` later changes the public route into the Worker, not the Worker-to-Container hop or this header-rebuilding code, so the verified value remains `1` for production. Smoke-test the production hostname after attachment to catch routing/configuration drift, but a different hop count is not expected from the hostname change itself.

## Browser security and caching

`_headers` is generated per environment and applied by Cloudflare Static Assets. `cloudflare/headers.js` renders it, and the Vite build emits it into `dist` from that environment's `wrangler.jsonc` variables (`vite build` for production, `vite build --mode staging` for staging), with no fallback. The production file is byte-identical to the former `public/_headers`. It sets CSP, `nosniff`, `no-referrer`, frame denial, and a restrictive permissions policy. The CSP allows:

- same-origin scripts, API fetches, assets, and forms;
- the environment's exact realtime endpoint (`wss://specialfindslb.com` in production);
- the environment's media host (`media.specialfindslb.com` in production) plus `data:` CSS images and `blob:` Admin upload previews;
- self-hosted fonts only (`src/styles/fonts.css`; no third-party font or stylesheet host).

`unsafe-eval` and wildcard sources are not allowed. `style-src 'unsafe-inline'` is currently required because React renders dynamic inline styles for charts, swatches, and a decorative transform; scripts remain self-only. Replacing those inline style attributes would allow removing this exception later.

Vite source maps are explicitly disabled. Cloudflare gives `/assets/*` immutable one-year caching and `index.html` revalidation. API cache headers remain Express-owned, and R2 object metadata remains immutable one-year caching.

## Local production-like verification

The normal `npm run dev` plus `npm run server` workflow is unchanged. The Cloudflare path is additional and requires Docker plus a current Wrangler:

```powershell
Copy-Item .dev.vars.example .dev.vars
# Edit only .dev.vars to point at an isolated local/development PostgreSQL database.
npm run cloudflare:dev
```

`npm run cloudflare:dev` is plain `wrangler dev`: Wrangler runs the production build hook itself (`npm run build && node cloudflare/check-dist.js production`, rebuilding on `src/` changes), builds the Container, and serves the Worker locally on port 8787. `.dev.vars` sets `DEPLOY_ENV=development` (no Access gate) and is ignored by Git and Docker. The example disables Resend and R2 so local verification sends no email and touches no production storage. Delete the local file when finished.

On 2026-10-22 the build hook and artifact check passed under `wrangler dev --enable-containers=false`, but the local Workers runtime (`workerd`) crashed with an access violation on the development machine, even for a hello-world Worker; Wrangler suggests an outdated Microsoft Visual C++ Redistributable. Docker was not running. This end-to-end path therefore still must be executed on a machine where both work.

## Later deployment commands — do not run yet

After the full audit, security fixes, Docker test, and staging `TRUST_PROXY` verification:

```powershell
npm ci
npm run test:cloudflare

npx wrangler secret put DATABASE_URL
npx wrangler secret put R2_ACCOUNT_ID
npx wrangler secret put R2_ACCESS_KEY_ID
npx wrangler secret put R2_SECRET_ACCESS_KEY
npx wrangler secret put RESEND_API_KEY
npm run db:migrate
npx wrangler deploy
```

`wrangler deploy` (and `wrangler versions upload`) runs the environment's `build.command` before reading `dist`: it rebuilds `dist` for that environment and aborts unless `cloudflare/check-dist.js` confirms the artifact (exact `_headers`, no other environment's site or media origin, no `http://localhost`, no `.invalid` placeholder). A stale or wrong `dist` therefore cannot be uploaded.

The last command is documentation only and was not executed while preparing this configuration. The config has no routes, so a later deployment still does not attach `specialfindslb.com` or `www.specialfindslb.com`. Add those routes and change DNS only after the release is approved. Attach `media.specialfindslb.com` directly to the R2 bucket; do not proxy normal media through the application Worker.

## Staging (WP1)

Staging is a separate deployment with its own identity, database, bucket, email mode and access gate. WP1-A (this code) prepares it; the provider work (WP1-B) is separately approved and not done. Until WP1-B's configuration commit replaces the `.invalid` placeholders and empty Access and database-host values in `env.staging`, `wrangler deploy --env staging` refuses at its build hook.

**Identity (`server/config.js`).** `DEPLOY_ENV` is `production`, `staging`, `development` or `test`, independent of `NODE_ENV`. Staging and production run with `NODE_ENV=production` and must set it explicitly; development and test default to their `NODE_ENV`. Startup refuses:

- outside production: the production hosts (`specialfindslb.com`, `www.`, `media.`) or the `special-finds-media` bucket; Resend without an exact `EMAIL_RECIPIENT_ALLOWLIST` or with a production sender domain;
- in production: `EMAIL_DELIVERY=sink` and any `EMAIL_RECIPIENT_ALLOWLIST`;
- `EMAIL_DELIVERY=sink` together with a `RESEND_API_KEY`;
- in staging and production: inherited `PG*` variables (pg would fill gaps in `DATABASE_URL` from them);
- in staging: a database host not listed in `DATABASE_ALLOWED_HOSTS`, or loopback; in development and test: any host but this machine (or `host.docker.internal` for `wrangler dev`).

**Email.** `EMAIL_DELIVERY=sink` (staging's default) wraps the transport, so Order emails and Admin password resets alike are marked sent with a `sink:` provider id; no key, no client, no network, and only the outbox key is logged. The Admin shows these as Sent. With Resend outside production, the transport refuses any recipient not on the allowlist before calling Resend (`recipient_not_allowed`, not retried).

**Database guard (`server/db/safety.js`).** Every new pooled connection, in every tool, checks that the server's database and session user are the ones `DATABASE_URL` names and reads the `deployment_environment` marker (migration 019). Staging and production require their own marker; any marker must equal `DEPLOY_ENV`; an unmarked database is refused by staging and production and accepted elsewhere. Only `npm run db:bootstrap` writes the marker.

**Access gate (`cloudflare/access.js`).** Staging runs the Worker first on every path (`run_worker_first: true`). Before any routing, including WebSocket upgrades, the request must carry a Cloudflare Access JWT verified against the team keys: RS256, issuer `https://<ACCESS_TEAM_DOMAIN>`, audience `ACCESS_AUD`, `exp` required, `nbf` checked, 30 s clock tolerance. A human needs an email in the `ACCESS_ALLOWED_EMAILS` secret; a machine needs the service token whose client ID is the `ACCESS_SERVICE_CLIENT_ID` secret (accepted only on staging). Missing configuration answers 503, a foreign host 404 and any other failure 403; the Access headers are removed before forwarding and Admin APIs still need the app session. Production (WP2) applies the same check to the Admin surface only (`/admin*`, `/api/v1/admin*`, `/api/v1/auth*`, realtime included), on the apex host only, for human identities only (no service token); the storefront stays public. Both environments first answer 404 for any non-canonical API path (segments of lower-case letters, digits, `-` and `_` only: no dots, encoded characters or trailing slash). A deploy is refused while an environment's `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` is empty.

**Runtime role.** Staging's app connects as `sf_runtime`, whose rights must be exactly the matrix in `server/db/runtimePrivileges.js` (security sweep B3.2 plus the marker). Every migration that adds a table, view or sequence updates the matrix in the same change. Staging startup verifies the role's effective rights, attributes, memberships, ownership and default privileges, and refuses to start on any difference.

**Operator commands** (owner's terminal, Neon's direct host, never the `-pooler` host, operator credentials). Set the staging configuration without putting the URL in shell history:

```powershell
$env:NODE_ENV = 'production'; $env:DEPLOY_ENV = 'staging'; $env:APP_ORIGIN = 'https://<staging host>'; $env:TRUST_PROXY = '1'
$env:MEDIA_STORAGE = 'local'; $env:MEDIA_DIR = 'C:\unused'; $env:EMAIL_DELIVERY = 'sink'
$env:DATABASE_ALLOWED_HOSTS = '<endpoint id>.<region>.aws.neon.tech'
$env:DATABASE_URL = [System.Net.NetworkCredential]::new('', (Read-Host 'Operator DATABASE_URL' -AsSecureString)).Password
npm run db:bootstrap -- --check   # retype the endpoint ID and database; identity and empty-database checks only
npm run db:bootstrap              # migrations, then one transaction: sf_runtime (LOGIN, no password), grants, verify, marker
```

Then set the role's password in psql as the operator (`\password sf_runtime`). The runtime `DATABASE_URL` uses `sf_runtime` with `sslmode=verify-full`. Later, `npm run db:migrate` in staging (same environment) refuses if `sf_runtime` is missing, applies migrations, then reconciles and verifies the grants in one transaction; a difference rolls back the grants and fails. `npm run db:verify-runtime`, run with the runtime URL, prints PASS or FAIL for identity, the matrix, refused role switches and refused writes.

A bootstrap that fails leaves the database unmarked (refused by everything) and non-empty (refused by a second bootstrap): delete and recreate the empty Neon project. Never bootstrap, clone or copy the retained project.

**Production (WP4)** uses the same commands with `DEPLOY_ENV=production` on a new, empty Neon project: the app then runs as `sf_runtime`, and startup refuses an unbootstrapped database, a role that differs from the matrix, or an unencrypted connection to a remote host.

## Launch checklist

- [ ] Complete the full system audit and final security sweep; fix and retest findings.
- [ ] Build/test the image with Docker; verify live/readiness, WebSocket upgrade, and SIGTERM using isolated resources.
- [x] Verify the Worker-to-Container forwarding topology in staging and commit numeric `TRUST_PROXY=1`.
- [ ] Neon on Free (owner decision 2026-10-23): history window confirmed at its Free maximum (6 h, 1 GB of changes), the 7-day target deferred; Usage page checked weekly; TLS connection string.
- [ ] Restore fence rehearsed on staging (`MAINTENANCE_MODE`), including the provider behaviour listed under Recovery.
- [ ] Backups (D28): age identity created offline with a second copy; backup bucket with a lock rule and a bucket-scoped token; first `recovery backup` + `media-backup` run and copied; a restore into a new Neon database timed and recorded (the local drill passed 2026-10-22).
- [ ] Run migrations separately and confirm the rerun applies zero.
- [ ] Install all five runtime-only secrets through Cloudflare secret management.
- [ ] Confirm the R2 custom domain and immutable object responses.
- [ ] Confirm the Resend sender/domain, then send one approved staging Order email.
- [ ] Create the owner Admin with `npm run admin:create`; there is no default account.
- [ ] Check both health endpoints through the Worker and confirm one Admin realtime socket.
- [ ] Exercise login and Track Order rate-limit spoof cases through the Worker.
- [ ] Retire the pre-WP1 staging Container and move staging to its own Neon project, bucket and Access-gated host (WP1-B). Until then it holds the production bucket, a Resend key and an unverified database connection.
- [ ] Only then attach apex/`www` routes and make the approved DNS changes.

## Runbooks

### Recovery: backups, restore and rollback (security sweep WP7)

**Neon stays on the Free plan (owner decision 2026-10-23).** No paid upgrade or new spending is approved. On Free, Neon's own recovery is instant restore inside a history window of **up to 6 hours, capped at 1 GB of changes**: a busy period can shorten it. A longer window (the 7-day target) is **deferred** until a paid plan is approved, and Neon's spending notifications and consumption quotas are not part of this setup. Free has its own hard limit instead: 100 CU-hours a month per project, after which that project's compute is suspended until the next month. Neon Free does not make the deployment cost-free: Cloudflare Workers, Containers and R2 bill or meter separately under the account's own plan. Independent encrypted backups, isolation and restore verification remain requirements whatever the plan.

**Proposed recovery targets** (not yet demonstrated on the providers; owner acceptance pending, D27/D28).

| | Database | Media | Configuration |
|---|---|---|---|
| Method | Neon instant restore (Free: up to 6 h, 1 GB of changes) + daily encrypted `pg_dump` off Neon | Daily incremental copy of every `media_files` object, never deleting | Git (code, `wrangler.jsonc`, migrations) + release manifest per deploy; secrets inventory (names only; values in the owner's password manager); exported DNS records; Access app and policy settings; Resend domain records; Neon settings |
| RPO | Minutes, inside the Free history window; otherwise up to 24 h (the last daily archive) | 24 h for new objects; 0 for anything already copied (copies are never deleted) | Per change |
| RTO | 1 h (history restore) / 4 h (archive restore) | 8 h | 4 h |
| Verification | Every run: `pg_restore --list`, SHA-256 of dump and archive, row counts in the manifest. Monthly: `npm run drill:restore` locally; quarterly: a restore into a new Neon database | `recovery media-verify` against the copy | Quarterly review |

**Demonstrated so far: local only** (`npm run drill:restore`, disposable Docker PostgreSQL 18.4, age 1.2.1, 2026-10-23). For a small fixture the recovery work took about 3 s (restore 2.0 s, migrate 0.1 s, post-restore 0.04 s, smoke 0.9 s). Every check passed: the archive is ciphertext, row counts match, the marker is restored, no migration is pending, the quarantine applied, integrity is clean, media verified, checkout refused, Admin sign-in works, no email sent. Tampered archives, the wrong key and non-empty targets were refused with nothing restored. **Not yet demonstrated:** any restore on Neon (history or archive), a real backup on the owner's machine, the R2 media copy, and the fence below on Cloudflare. Record real timings at the first quarterly restore.

**Keys (age).** Archives are encrypted with [`age`](https://age-encryption.org) to public recipients, so the backup machine never holds a key that can read them. Create the identity once, offline: `age-keygen -o special-finds-backup.key`. Keep the key file in the password manager and a second, offline copy (a USB key in a safe place); put only its `age1…` public key on the backup machine. Losing every copy of the identity makes every archive unreadable: the monthly drill should decrypt with the stored copy, not a fresh one.

**Daily backup** (owner's machine; operator credentials; the direct host, never `-pooler`):

```powershell
$env:NODE_ENV = 'production'; $env:DEPLOY_ENV = 'production'   # the database's marker; staging uses staging
$env:DATABASE_URL = [System.Net.NetworkCredential]::new('', (Read-Host 'Operator DATABASE_URL' -AsSecureString)).Password
$env:PG_BIN = 'C:\Program Files\PostgreSQL\18\bin'               # pg_dump/pg_restore 18 or newer than the server
npm run recovery -- backup --out D:\special-finds-backups\db --recipient age1…
npm run recovery -- media-backup --manifest D:\special-finds-backups\db\<name>.manifest.json --to D:\special-finds-backups\media
```

`backup` writes `<name>.dump.age` and `<name>.manifest.json` (no customer data: checksums, migration head, row counts, the media list). Copy both, and new media files, to the backup bucket (D28): its own bucket, a bucket lock rule (for example 35 days), and an Object Read & Write token scoped to that bucket only. R2 has no write-only token, so the lock, not the token, protects the copies; only an account admin can remove a lock rule.

**Release manifest.** Before each deploy, `npm run recovery -- release-manifest --worker-version <id> --image <digest>` (the IDs from the deploy output). It records the commit, every migration by hash, and the `wrangler.jsonc`, lockfile and Dockerfile hashes. Keep it with the deploy notes: a rollback may only go to a release whose code supports the current migration head.

**Every restore is fenced outside the database.** A restored database brings back its own past: checkout open, old Admin sessions valid, unsent email pending. A pause or a hold stored in the database is undone by the restore itself, so the fence is configuration. With `MAINTENANCE_MODE=on`:

- The Worker answers every API request and WebSocket upgrade with 503 before the Container. The one exception is `/api/v1/health/live`, which passes through.
- The Container opens no database connection, starts no email dispatcher or realtime, and refuses upgrades.
- Static pages still load. The storefront shows its unavailable message.

1. **Fence up.** Deploy with `MAINTENANCE_MODE` and `EMAIL_DELIVERY` set to `on` and `disabled` in `wrangler.jsonc` (or `npx wrangler deploy --var MAINTENANCE_MODE:on --var EMAIL_DELIVERY:disabled`), and record it in the release manifest.
2. **Verify the fence before touching the database.**
   - `GET /api/v1/health/live` answers `{"status":"ok","maintenance":true}`. An old instance answers without `maintenance`.
   - Any other API path answers 503 `maintenance`.
   - `npx wrangler containers instances <application id>` lists no instance from before the deploy.
   - Wait until all three hold. Open Admin sockets end when the old instance stops (code 1001 in the rehearsal).
3. Record the restore point and the reason.
4. **Restore** (paths below). If the database changed, point the Container's `DATABASE_URL` at the restored one while still fenced.
5. **Quarantine and verify, still fenced:**
   - `npm run recovery -- post-restore`. In one transaction it deletes every Admin session and reset link, holds every unsent email, pauses checkout and records `database_restored`. It then checks the migration head and runs the integrity SQL, and exits 1 with the problems if any remain.
   - Revoke Cloudflare Access sessions (Zero Trust → My Team → Users → Revoke session).
   - `npm run recovery -- media-verify --manifest <name>.manifest.json` (live bucket). Copy missing objects back from the media copy.
   - Reconcile Orders placed after the restore point from the Admin new-order emails and the Resend log; re-enter them by hand if needed.
6. **Fence down, one step at a time.**
   - Deploy the current patched release (never an older, vulnerable one) with `MAINTENANCE_MODE=off` and `EMAIL_DELIVERY=disabled`.
   - Sign in (old sessions are gone) and check Orders, Inventory and the Security card. Checkout stays paused: post-restore paused it.
   - Review held emails (`npm run email:list`). Release the ones still worth sending (`npm run email:release -- --ids 12,13`; anything older than 24 h expires instead) and cancel the rest.
   - Deploy with email delivery on.
   - Resume checkout in Store Details.

**Rehearsed locally on 2026-10-23** (`npm run drill:restore`, disposable resources only):
- **Snapshot:** checkout open, one valid old session, 6 pending emails.
- **Fence up:**
  - The old instance stopped; its Admin socket closed with 1001 and its port refused connections.
  - The fenced instance answered only 503 through 165 probe rounds: storefront, checkout, the old Admin cookie and WebSocket upgrades.
  - The runtime role had no connection to the restored database until quarantine finished.
- **Fence down:**
  - The old session was refused (401) and its socket refused.
  - Checkout answered `checkout_paused`.
  - A full dispatcher cycle sent nothing.
- **Counterfactual:** the same archive restored without the fence (on a scratch database) accepted the old session (200) and a new Order (201), and sent 6 emails.

**Provider behaviour still to verify on staging before relying on this in production:**
- How quickly a Worker deploy applies everywhere, and whether requests already in flight on the old version still reach the old Container.
- That a Container rollout stops the old instance (the documentation describes SIGTERM, then up to 15 minutes before SIGKILL), and that sockets proxied through it close.
- That `MAINTENANCE_MODE` reaches the new instance (the Worker passes it through `containerEnvironment`).
- The exact `wrangler deploy --var` behaviour compared with editing `wrangler.jsonc`.
- What `wrangler containers instances` shows during a rollout.

**Restore paths.**

- **Inspect a past state (always first):** Branches → New branch → parent `production` → a point before the incident. Connect it with the SQL Editor or a throwaway local `DATABASE_URL`; production is untouched. Delete the branch afterwards.
- **A. Accidental row deletion:** inspect as above, export only the affected rows, re-insert them into `production` in a transaction. Rolling the whole database back would also discard every later Order.
- **B. Bad migration:** prefer a forward-fix migration (applied migrations are checksummed and cannot be edited). Otherwise restore as in C.
- **C. Corruption or loss, inside the history window** (Free: up to 6 h and 1 GB of changes): `production` → Backup & Restore → Restore from history → timestamp. Neon keeps the pre-restore state as `production_old_<timestamp>`; the connection string is unchanged. Then steps 5–6 above.
- **D. Off-Neon archive:** create a **new, empty** database (or Neon project/branch); never restore over the retained or production database. With `DATABASE_URL` pointing at it (operator, direct host):
  `npm run recovery -- restore --archive <name>.dump.age --manifest <name>.manifest.json --identity <key file>` asks you to retype the target host and database, refuses a non-empty target, the source database, or any checksum mismatch, and compares every table's row count with the manifest. Then `npm run db:migrate` (applies nothing, re-grants the runtime role: the dump carries no privileges) and the quarantine (step 5 above). A restore into a new Neon project needs the `sf_runtime` role there first (bootstrap refuses a non-empty database: create the role and its password as the operator, then `db:migrate` reconciles and verifies the grants).


**Media.** R2 has no versioning, and a deleted object is gone. Objects are immutable (a new upload gets a new key) and are only deleted when nothing references them, so the media copy, which never deletes, holds every object any backup can reference as long as `media-backup` runs after each database backup. Objects uploaded and deleted between two runs can be lost; that is the 24 h media RPO. Keep originals of product photos outside R2 as a further fallback.

### Checkout abuse (security sweep WP3)

Limits (owner decisions 2026-10-22, `shared/limits.js`): per client (one IPv4 address or one IPv6 /64) 10 checkout attempts per 10 minutes, every attempt counted, before the request body is read; 60 per 10 minutes for the whole store; at most 3 Orders per mailbox and 3 per phone number in 24 hours (case, `+tags` and Gmail dots count as the same mailbox); at most 20 lines and 5 units per line. The attempt limits are held in memory by the single Container instance (`max_instances: 1`), so they apply store-wide but reset when it restarts; the per-contact caps live in the database. Shoppers see a plain message and keep their cart.

- **Fake Orders:** Admin → Orders → open one → Cancel as spam, or tick several Pending rows → Cancel N as spam. The reservation is released, no email goes to the address used, and each cancellation is a security event. A bulk cancel changes nothing if any selected Order has moved on from Pending.
- **Under attack:** Store Details → Pause checkout. Browsing and carts keep working, new Orders are refused (503), placed Orders are unaffected, and both the pause and the resume are security events. Resume when the alert clears.
- **Stock:** reservations do not expire (D25). After cancelling fake Orders, check Inventory for anything still reserved.
- **Products:** an ordered Product can only be archived (D26).

### Detection and alerts (security sweep WP6)

The Admin overview's Security card shows three signals against their thresholds (last hour) and the latest 20 events. Crossing a threshold sends one alert email per hour to every enabled Admin; the email lists the next steps.

| Signal | Threshold | First steps |
|---|---|---|
| Failed sign-ins, password confirmations and reset attempts | 10 / h | Review events; if not yours: keep Access limited to your identity, reset the Admin password, Sign out of all devices |
| Checkout attempts refused by a limit: every refusal by the attempt limits (counted in memory by the single instance, so a restart resets it) plus every per-contact cap refusal (stored events). The event log keeps one row per client per window | 20 / h | Cancel fake Pending Orders as spam; pause checkout if it continues |
| Order email failed, expired, delayed over an hour, or held by the budget | 1 / h | Check the Orders' email status; review held emails (`email:list`) |

Outside the app (manual, weekly and after any alert): Cloudflare Security Analytics and Workers metrics for 5xx bursts; Zero Trust → Logs → Access for sign-ins and MFA outcomes; the Neon Usage page for each project (Free: 100 CU-hours a month per project, then that project's compute is suspended); Cloudflare usage for Workers, Containers and R2; the Resend dashboard for bounces and complaints; `npm run recovery -- integrity`.

**What is logged.** The app writes no access log. Log lines carry an event name, a request id, an error class or SQLSTATE and safe codes, never request bodies, tokens, passwords, emails, addresses or error messages (`server/middleware/errors.js`, T-O01). Worker invocation logs are off, so URLs (including reset links) are not stored; Worker and Container logs are on. `security_events` keeps UTC time, event, outcome, Admin id, Order id, a coarse IP prefix (/24 or /48) and the request id; it is append-only and holds no customer data. Keep at least 90 days; a retention purge is a Tier 2 item.

### Database roles and timeouts (security sweep WP4)

Staging and production run as `sf_runtime` with exactly the rights in `server/db/runtimePrivileges.js`; startup, `db:migrate` and `db:verify-runtime` verify them. The role also carries fixed settings, applied by bootstrap and every `db:migrate` and verified exactly (no other setting, no per-database override). The operator equivalent, if ever needed by hand:

```sql
ALTER ROLE sf_runtime RESET ALL;
ALTER ROLE sf_runtime SET statement_timeout = '15s';
ALTER ROLE sf_runtime SET lock_timeout = '5s';
ALTER ROLE sf_runtime SET idle_in_transaction_session_timeout = '60s';
-- check: SELECT setconfig FROM pg_db_role_setting WHERE setrole = 'sf_runtime'::regrole;
```

New sessions pick the settings up; existing pool connections keep theirs until they reconnect.

### Email

Orders do not depend on email delivery. Resend failures leave outbox messages Pending for retry or Failed after the existing limit. Do not hand-edit outbox rows. Each row has its own random key (`outbox:<uuid>`), used as the Resend idempotency key, so retries of one message are deduplicated by Resend for 24 hours and a reused Order id can never collide. Delivery is bounded attempts with provider deduplication, not exactly-once: a held, expired or cancelled message is never sent.

- **Expiry.** An unsent message older than 24 hours becomes Expired and is never sent (the dispatcher expires them before each claim). Expiries, terminal failures and delays over an hour raise the email-delivery alert.
- **Daily budget.** Past 200 customer emails in 24 hours, new customer emails are Held (the Admin new-order email never is) and the alert is raised. Review with `npm run email:list` (recipient domains only), then `npm run email:release` or `npm run email:cancel` (optionally `-- --ids 12,13`).
- **Quarantine.** `npm run email:hold` holds every pending and sending message: before a restore, an environment change or re-enabling delivery. Every hold, release and cancel is a security event. Investigate the existing safe codes (`resend_unauthorized`, `resend_sender_rejected`, `resend_rate_limited`, `resend_quota_exceeded`, `resend_unavailable`, `resend_unreachable`, and `transport_timeout`) without logging the API key.

### Realtime

The bell is eventually correct over HTTP; the socket only asks the browser to refetch. Check the exact path, `Upgrade` forwarding, session cookie, and exact Origin. A 401 means the session is invalid and a 403 means the Origin failed. The Worker adds no alternate token or authorization path.

### Media

Uploads remain Admin browser to protected Express API to R2. Public DTO URLs use `https://media.specialfindslb.com/<opaque-key>`. There are no browser R2 credentials, presigned upload flow, or upload CORS requirement. If an object write succeeds but its database insert fails, the existing adapter attempts cleanup and logs only the safe `media_cleanup_failed` code if cleanup also fails.

Uploads are stored at most 1600 px on the long edge (the PDP gallery is at most 448 CSS px wide), after EXIF orientation. Only the hard delete of a never-ordered Product removes media (an ordered Product is archive-only, D26), and never one an order line still references (`order_items.image_file_id`, RESTRICT), so historical Order and email thumbnails keep working; an abandoned upload or a replaced brand logo or category image stays in R2 and `media_files` (counted by the integrity check below). R2 deletion cannot be undone, so there is no automatic sweeper.

### Integrity check (read-only)

`server/recovery/integrity.sql` is the single definition. Paste it into the Neon SQL Editor on any branch, or run `npm run recovery -- integrity` (exit code 1 on any problem). Every returned row is a problem except the `info:` rows. Post-restore and the restore drill run the same file.
