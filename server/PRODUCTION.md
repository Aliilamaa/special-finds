# Production operations

Special Finds production has been live since 2026-10-25 02:34 UTC; checkout has been open since 2026-10-27 02:10:55 UTC (owner-authorized, operator SQL; see Checkout pause and resume): Worker `special-finds` on `specialfindslb.com` (`www` redirects to it) and one Container application, `a03006d8-560c-4767-a666-b97391b887e5`. Since 2026-10-25 15:05 UTC the Admin signs in with the app's own username and password, with no Cloudflare Access step (Production Admin sign-in). The live release and its rollback are under [Release rollback](#release-rollback-the-worker-and-the-container-image-are-separate). Staging (WP1) has been live behind Cloudflare Access since 2026-10-24; the staging Worker built before WP1 and its Container application were deleted on 2026-10-23 (see [Retiring a Container application](#retiring-a-container-application)).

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

`wrangler.jsonc` declares custom-domain routes for `specialfindslb.com` and `www.specialfindslb.com`; `workers_dev` and preview URLs are disabled. The www-to-apex redirect is a separate Cloudflare zone rule, not a Worker route. A production `wrangler deploy` updates the Worker already serving those domains. It declares one `BackendContainer` maximum and routes every request to the stable `primary` instance. This is deliberate: login and Track Order limits are in-process, as are the realtime registry and email dispatcher. Do not raise `max_instances` or choose multiple Container names until rate limiting uses shared storage and the other process-local behavior has been reviewed. This is an initial deployment constraint, not the permanent scaling design.

In production the Container stays active between requests so the email outbox dispatcher can retry. Staging sleeps after 15 idle minutes (no request and no open socket; a visible Admin tab's realtime socket keeps it awake) and the next request starts it again: on start the dispatcher sends whatever fell due meanwhile, and the in-memory limits and checkout-refusal tally start from zero, as after any restart (`production.test.js` "sleep cycle").

Verified on staging, 2026-10-24:
- **Idle stop:** exactly 15 minutes after the last request, three times.
- **Cold start:** 2.9–3.5 s to a ready database. A hidden Admin tab sends nothing, and restoring it reconnects realtime in 3.8 s, which starts the Container.
- **After the restart:** live new-order events, the customer email and checkout all work.
- **Object resets:** Cloudflare resets the Container's Durable Object now and then, even without a deploy ("Durable Object reset because its code was updated"). The library restarts the idle timer on each reset, which once kept an idle instance up for over 31 minutes.
  - `BackendContainer` therefore saves the deadline at each alarm and restores it after a reset while the instance runs.
  - Verified: after a reset at about 04:15 the deadline stayed 04:21:08, and the stop came on time.
- **Lifecycle logs:** each alarm logs whether the instance is running, the requests and sockets still open, and the seconds left before the idle stop (`wrangler tail --env staging`). Cloudflare can still restart either; the existing database claim/lease behavior and graceful shutdown remain authoritative.

A running Container keeps the configuration it started with. `BackendContainer` stores a hash of that configuration; when a Worker version with other values (a variable, `MAINTENANCE_MODE` or a secret) sends it a request, the object resets, stops the old instance (SIGTERM) and the next request starts one with the current values. That first request fails; the switch took 11–16 s in the rehearsal (Recovery below). Deploy each version to 100% of traffic: a percentage split between versions with different values would reset the object on alternating requests.

### Placement and database distance

Containers start "nearest to the request with a pre-fetched image" unless constrained, and every API request makes one or more sequential round trips to Neon in Frankfurt. Staging first ran in `ewr17` (Newark): ~85 ms per query and ~800 ms for `/api/v1/storefront` from Beirut. Both environments now set `"constraints": { "regions": ["EEUR"] }`. Staging measured `txl01` (Berlin, ~13 ms per query); `WEUR` gave `dub03` (Dublin, ~25 ms). After every deploy, check the location and keep it in Europe:

```powershell
npx wrangler containers list                     # application id
npx wrangler containers instances <application-id>   # LOCATION column
```

A deploy that changes the image replaces the running instance through a rollout; requests during that swap can wait several seconds. `wrangler containers instances` keeps one record per object across process restarts (same id and creation time), so it shows placement, not which process or configuration is running: ask `/api/v1/health/live`.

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

### Migration 023: Product creation idempotency (historical release)

`023_product_creation_idempotency.sql` adds two nullable columns to `products`, a pair check, and a unique constraint on `creation_key`. Existing rows remain unchanged and older application images ignore the columns. The unique constraint is the database-level concurrency boundary for initial Product creation; no new table, sequence, runtime privilege, data rewrite, or Product backfill is involved.

The following was the release procedure for migration 023; its Product-creation pause and lock analysis do not describe later migrations. See the current direct-production sequence below.

For an approved migration 023 release:

1. Record the live Worker version and Container image, confirm a current encrypted database backup plus the provider restore point, and verify the backup before changing the database.
2. Pause Admin Product creation for the migration and Container rollout window, until the new backend is healthy and the Admin has refreshed to the new frontend. Existing checkout, COD, Orders, and product reads need not be paused.
3. Use the verified direct operator connection and run `npm run db:migrate`. Migration 023 sets a transaction-local 5-second `lock_timeout`; stop instead of retrying immediately if `ALTER TABLE products` cannot take its brief `ACCESS EXCLUSIVE` lock. The nullable columns themselves are metadata-only, while the unique constraint scans existing rows. Schedule the window according to the measured production `products` table size and write traffic.
4. Rerun the migrator and require zero pending migrations. Verify both columns, the pair check, and `products_creation_key_unique`, then deploy backend and frontend together. The migrated schema is backward-compatible during the Container rollout when the new Worker can briefly reach the old image. Product creation must stay paused during that interval: the new frontend requires the new creation API, while a cached old frontend is deliberately refused by the new API and must refresh.
5. Smoke-test one Admin draft creation, a retry with its same key, activation retry, media association, ordinary edit/inventory, COD checkout, and the four Special Finds corrections. Do not create test records on production unless that data-changing smoke test receives separate approval.

Application rollback does not require a database rollback: leave the nullable columns and constraints in place and restore the recorded Worker/image pair. Dropping them during an incident would need another `ACCESS EXCLUSIVE` lock and would discard the durable keys, so do not do it. If a later schema rollback is approved, first prove no new image is running, back up the database, then use a separately reviewed migration to drop the unique constraint, pair check, and columns.

### Migration 024: Homepage Pictures

`024_homepage_pictures.sql` adds the `homepage_pictures` table and ordering index. Each row references an existing `media_files` image with `ON DELETE RESTRICT`; positions are unique and positive, and alternative text is limited to 1–120 characters. It does not rewrite Product, inventory, stock movement, Order, or Order Item data. Existing application images do not query this table and remain compatible. The new application reads and writes it, so apply the migration before deploying that application.

`server/db/runtimePrivileges.js` grants `sf_runtime` only `SELECT`, `INSERT`, `UPDATE`, and `DELETE` on this table. `npm run db:migrate` applies pending migrations and reconciles/verifies the runtime privilege matrix; the new application refuses an incomplete schema or privilege matrix. Migration 024 is additive: application rollback leaves the table and rows in place. Do not reverse it during an application rollback.

### Migration 025: Option-value images

`025_option_value_images.sql` adds nullable `product_option_values.media_id`, a foreign key to `product_media(id)` with `ON DELETE SET NULL`, and a partial index. Existing option values remain image-less and existing catalogue, inventory, and Order data is unchanged. Product writes validate that an assigned image is active and belongs to that Product. The existing `sf_runtime` `SELECT`/`INSERT`/`UPDATE` table grants on `product_option_values` also cover this new column; the exact matrix is still reconciled and verified by `npm run db:migrate`. Apply 025 before deploying code that reads or writes option-value images. It is backward-compatible with the current application image. Application rollback leaves the nullable column and index in place; do not reverse the migration during rollback.

### Migrations 026 and 027: Staged Product media saves

`026_staged_product_saves.sql` adds durable Product-save operation and staged-media tables; `027_staged_storage_attempts.sql` adds fenced storage-attempt tracking and retains completed-create idempotency records after a Product is deleted. The tables contain no preexisting Product, inventory, movement, or Order data. The runtime privilege matrix grants the application only the table rights it needs. Apply both migrations before deploying the Worker/container code that uses staged uploads and scheduled cleanup. The previous application image ignores these tables, so application rollback leaves both migrations and any rows in place; do not reverse the migrations during rollback.

Hard-deleting a never-ordered Product also deletes its only creation-key record. That is acceptable for the current Product lifecycle: the editor clears the key once it adopts the Product, and deletion is an explicit authenticated action. A stale client retry after that deliberate deletion could create a new Product. Preserving keys beyond Product deletion would require a tombstone/idempotency table and is intentionally not part of this release.

## Runtime configuration

Committed non-secret Worker variables are:

```text
NODE_ENV=production
DEPLOY_ENV=production
APP_ORIGIN=https://specialfindslb.com
MEDIA_STORAGE=r2
R2_BUCKET_NAME=special-finds-media-production
R2_PUBLIC_BASE_URL=https://media.specialfindslb.com
EMAIL_DELIVERY=resend
RESEND_FROM_EMAIL=orders@specialfindslb.com
RESEND_FROM_NAME=Special Finds
```

These runtime-only secret names must exist on the production Worker; verify names with `npx wrangler secret list --name special-finds` and never print or commit their values or put them in a `VITE_*` variable:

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

## Direct production release sequence (approval required; do not run during preparation)

The owner-approved release path is direct to production; it does not require a separate staging deployment. `wrangler.jsonc` already routes the production Worker on `specialfindslb.com` and `www.specialfindslb.com`, with `workers_dev` and preview URLs disabled. Therefore `npx wrangler deploy` is a live production change, not a route-free preview. Attach `media.specialfindslb.com` directly to the R2 bucket; do not proxy normal media through the application Worker.

### Before the release

1. Use a reviewed, committed release tree. Run `npm ci`, `npm test`, `npm run lint`, `npm run build`, and `npm run test:cloudflare`; require the disposable PostgreSQL staging/bootstrap runtime tests to pass on a machine with Docker. Keep the production and staging databases out of those tests.
2. Confirm the required production Worker secret names with `npx wrangler secret list --name special-finds`; do not expose values. The required names are listed under Runtime configuration. Supply or change secret values only through the approved secure workflow.
3. Record the current Worker version and container image before a release:

   ```powershell
   npx wrangler deployments list
   npx wrangler containers info a03006d8-560c-4767-a666-b97391b887e5
   ```

4. Require a current successful production backup verification and a Neon provider restore point before the migration. For an immediate backup, use GitHub Actions â†’ `backup` â†’ **Run workflow**, select `production` and `backup`, on `main`. The supported workflow uses the protected production backup credentials; it creates the encrypted archive and manifest, verifies the archive, copies the backup and media to the locked off-site bucket, then runs the 26-hour freshness/integrity and bucket-size check. Review its run summary and require no problems. Do not paste secrets into commands or logs.

The equivalent supported recovery commands are `npm run recovery -- backup --out <protected-directory> --recipient <age-public-recipient>`, then `npm run recovery -- offsite-upload --manifest <manifest>`, `npm run recovery -- offsite-media --manifest <manifest>`, and `npm run recovery -- offsite-verify --max-age-hours 26`. They require the environment variables and credentials documented under Recovery; use only the direct production database endpoint for the database backup. The backup command records table row counts and the migration head, checks the PostgreSQL archive with `pg_restore --list`, hashes the dump and encrypted archive, encrypts to the public age recipient, and removes the plaintext dump. Upload refuses to replace an object, reads each stored object back for a hash comparison, and writes the manifest after the archive. `offsite-verify` checks the newest backup's age, environment marker, archive hash/size and bucket usage. The media copy reports unavailable objects as a failure.

The last documented production restore drill completed on 2026-10-25 into a new empty database; the archive, manifest, hashes, `pg_restore --list`, restored row counts, migration head, and quarantine checks passed. Confirm the recorded drill evidence and current scheduled backup workflow run before each release. Restore only into a new empty recovery database, never over production. A provider restore point and a successful backup verification do not themselves authorize a restore.

**Production backup #47 restore verification, 2026-11-15:** the encrypted backup created at `2026-11-15T14:57:36.711Z` was decrypted and validated, then restored into an isolated PostgreSQL 18.7 database. Archive and plaintext hashes, `pg_restore --list`, restored row counts, migration head, quarantine, and post-restore checks passed except for one `stock movement history disagrees with On hand` integrity finding. The historical cause remains deferred; do not infer its origin or reconcile inventory as part of an application release.

**Production backup #68 restore verification, 2026-11-26:** the encrypted production backup created at `2026-11-25T22:50:45.458Z` was decrypted using an existing matching recovery identity and restored into an isolated PostgreSQL 18 database. Archive and plaintext hashes, manifest row counts, `pg_restore --list`, migration head, and integrity checks passed. The source and restored database both have migration head `025_option_value_images.sql`, matching table counts, and exactly one identical integrity finding: `stock movement history disagrees with On hand` for variant 9. The source and restored variant row and its complete movement history matched: product 6, SKU `DKNY-Tote-Black`, inactive variant, `stock = NULL` (effective on-hand quantity 0), latest movement 18 with `stock_after = 1`. This is the accepted inventory discrepancy for the release; no stock or movement history was changed. The business owner must confirm physical inventory before any later correction. No other integrity findings or unexpected source/restore data differences were found.

**Follow-up bug (deferred from this release):** the product update API accepts `onHand: null` and can persist a null stock value, while `productService` creates a stock movement only for non-null `onHand`. An API caller can therefore clear stock without a matching movement. Fix the server-side validation/write behavior in a separately reviewed change; retain the integrity check. Do not treat the known variant 9 discrepancy as proof of when or how this path was used.

### Apply schema, then deploy

1. With release authorization and `DATABASE_URL` set to the verified direct production operator connection, run `npm run db:migrate`. The deployment migrator requires the existing `sf_runtime` role, applies pending migrations in order, then reconciles and verifies the exact runtime grants in one transaction. Run it a second time; require zero migrations applied and the runtime matrix to verify. Confirm migrations `026_staged_product_saves.sql` and `027_staged_storage_attempts.sql` are present in `schema_migrations` and their tables, indexes, and constraints exist before continuing. Do not run this command against a pooler endpoint or from application startup.
2. With release authorization, run `npx wrangler deploy --secrets-file <protected-quarantine-secrets-file>` from the reviewed release commit, supplying `R2_STAGING_ACCESS_KEY_ID` and `R2_STAGING_SECRET_ACCESS_KEY` together. Wrangler runs the configured production build and `cloudflare/check-dist.js production`, uploads the Worker/assets and rolls out the changed Container image. It uses the configured routes and the default 100% deployment; do not split traffic between Worker versions with different Container configuration. The Worker version becomes live before the Container rollout completes, so the old image may receive requests briefly. Migrations 026 and 027 are backward-compatible with that old image. The production hourly cleanup trigger must remain enabled only with the compatible backend and schema deployed.

### After deploy and rollback

1. Record the new Worker version and Container image/location with `npx wrangler deployments list`, `npx wrangler containers info a03006d8-560c-4767-a666-b97391b887e5`, and `npx wrangler containers instances a03006d8-560c-4767-a666-b97391b887e5`. Require one production instance in the configured Europe region.
2. Run `npm run check:public` and require all checks to pass. It verifies liveness/readiness, public storefront and checkout state, Admin unauthenticated refusals, www redirect, security headers/media, production routing, and staging Access. Then perform approved read-only storefront checks for Homepage Pictures, variant display/selection, cart and current policy visibility. Do not submit a production Order or save/upload production content as a test without separate approval.
3. If only Worker behavior is faulty and the Container image is healthy, run `npx wrangler rollback <recorded-worker-version>`. This does not restore the image.
4. If the new Container image fails health or behaves incorrectly, copy `wrangler.jsonc` to `wrangler.image-restore.jsonc`, change only the production `containers[0].image` to the recorded previous image digest, and run `npx wrangler deploy --config wrangler.image-restore.jsonc`. Then run `npx wrangler rollback <recorded-worker-version>` to restore the matching Worker version. Verify both health endpoints and the recorded image, then remove the temporary config. Keep migrations 024 through 027 and their data; do not run reverse migrations as part of application rollback.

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

**Access gate (`cloudflare/access.js`).** Staging runs the Worker first on every path (`run_worker_first: true`). Before any routing, including WebSocket upgrades, the request must carry a Cloudflare Access JWT verified against the team keys: RS256, issuer `https://<ACCESS_TEAM_DOMAIN>`, audience `ACCESS_AUD`, `exp` required, `nbf` checked, 30 s clock tolerance. A human needs an email in the `ACCESS_ALLOWED_EMAILS` secret; a machine needs the service token whose client ID is the `ACCESS_SERVICE_CLIENT_ID` secret (accepted only on staging). Missing configuration answers 503, a foreign host 404 and any other failure 403; Admin APIs still need the app session. Production has no Worker Access check (owner decision 2026-10-25, see Production Admin sign-in): its Admin surface (`/admin*`, `/api/v1/admin*`, `/api/v1/auth*`, realtime included) is served on the apex host only (404 elsewhere, 503 without a valid `APP_ORIGIN`) and protected by the app's own sign-in and session; the storefront stays public. In both environments the Access headers (`Cf-Access-Jwt-Assertion`, `Cf-Access-Client-Id`, `Cf-Access-Client-Secret`) are removed before anything reaches the Container, and any non-canonical API path is a 404 first (segments of lower-case letters, digits, `-` and `_` only: no dots, encoded characters or trailing slash). A staging deploy is refused while its `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` is empty.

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

**The runtime password.** On Neon, `\password` doesn't work: Neon refuses pre-hashed passwords (which psql's `\password` sends), and its console resets only a role that already has a password. So, as the operator, in psql opened from the operator file (`sslrootcert=system` lets psql verify Neon's certificate against Windows' trusted roots; Node's `pg` must not get that parameter):

```powershell
$url = ((Get-Content "$HOME\.special-finds\staging-operator.env" -Raw).Trim() -replace '^DATABASE_URL=', '') + '&sslrootcert=system'
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" $url
```
```sql
DO $$BEGIN EXECUTE format('ALTER ROLE sf_runtime PASSWORD %L', gen_random_uuid()::text || gen_random_uuid()::text); END$$;
```

That gives `sf_runtime` a throwaway password generated on the server. Nobody sees it, and only the `DO` statement can reach a log.

Then, in the Neon console, reset `sf_runtime`'s password (the project's branch → Roles & Databases → `sf_runtime` → Reset password). Neon shows the final password once:
- Keep it in the password manager.
- Write the runtime URL to a file outside the repository: `sf_runtime`, the direct host (never `-pooler`), `sslmode=verify-full`.

Both steps change only the password: attributes, memberships, settings and grants stay as the bootstrap made them (checked on staging, 2026-10-24).

The Neon console may not list `sf_runtime` at all, because it was created by SQL; that was the case on production, 2026-10-25. In that case, set the permanent password over the verified operator connection with a plaintext `ALTER ROLE`, keeping it out of every statement text:
1. Send the password as a bind parameter to `set_config('sf.runtime_password', $1, true)` inside a transaction.
2. Apply it with `DO $$BEGIN EXECUTE format('ALTER ROLE sf_runtime PASSWORD %L', current_setting('sf.runtime_password')); END$$`.

Write the runtime file before committing, and remove it if the change does not commit. Afterwards, compare a snapshot of the role and run `db:verify-runtime`.

Later, `npm run db:migrate` in staging (same environment) refuses if `sf_runtime` is missing, applies migrations, then reconciles and verifies the grants in one transaction; a difference rolls back the grants and fails. `npm run db:verify-runtime`, run with the runtime URL, prints PASS or FAIL for identity, the matrix, refused role switches and refused writes.

A bootstrap that fails leaves the database unmarked (refused by everything) and non-empty (refused by a second bootstrap): delete and recreate the empty Neon project. Never bootstrap, clone or copy the retained project.

**Production (WP4)** uses the same commands with `DEPLOY_ENV=production` on a new, empty Neon project: the app then runs as `sf_runtime`, and startup refuses an unbootstrapped database, a role that differs from the matrix, or an unencrypted connection to a remote host.

### Retiring a Container application

Rehearsed on 2026-10-23 with disposable resources and dummy credentials (see Recovery for the setup):

- `npx wrangler containers delete <application id>` sent SIGTERM to the running process within about 2 s (its realtime socket closed with the app's own 1001).
- Afterwards the Worker could not start a Container at all: every request answered "There is no container application assigned to this Durable Object namespace". This held for 17 minutes, including:
  - a secret change;
  - a rollback to the first version, with its older code and credentials, through the Durable Object's code update.
- `wrangler containers instances` then reports `APPLICATION_NOT_FOUND`. Only `wrangler deploy` creates an application again, with a new ID.
- **A rollback restores that version's secrets, and a deploy after it carries them forward.** Once an application exists again, older credentials in a Worker's version history can start a Container (the new application's first instance came up with the rolled-back credential). Credentials that must never run again therefore need their Worker deleted (`wrangler delete`, which removes its versions and secrets), not redeployed, or rotation at the provider.
- The application's images stay in the registry (`wrangler containers images list`) until deleted separately.

**The pre-WP1 staging application** (`a037e644-4112-46a8-b9c4-50530c248871`) was deleted on 2026-10-23 at 21:53 UTC:
- Before deletion: 0 live instances, one `inactive` instance record created 2026-10-23 04:36 UTC, and Worker secrets `DATABASE_URL`, `R2_*` and `RESEND_API_KEY`.
- After deletion: `No containers found.` and `APPLICATION_NOT_FOUND`.
- The Worker `special-finds-staging` was deleted on 2026-10-23 at 22:16 UTC, with the owner's approval. Its 10 versions and the old secrets went with it: the retained Neon database, the production bucket and Resend.
- Preserved: the retained Neon project, both R2 buckets and `media.specialfindslb.com`.
- Those credentials stay valid at the providers until rotated (register → Credential rotation before launch).
- The recreated staging Worker must show only versions from its first deploy onward, holding staging values only.

## Launch checklist

- [x] Complete the full system audit and final security sweep (WP1–WP7); fix and retest findings. The full penetration test (WP8) is deferred by the owner (2026-10-24).
- [ ] Build/test the image with Docker; verify live/readiness, WebSocket upgrade, and SIGTERM using isolated resources.
- [x] Verify the Worker-to-Container forwarding topology in staging and commit numeric `TRUST_PROXY=1`.
- [ ] Neon on Free (owner decision 2026-10-23): history window confirmed at its Free maximum (6 h, 1 GB of changes), the 7-day target deferred; Usage page checked weekly; TLS connection string.
- [x] Restore fence rehearsed on staging (`MAINTENANCE_MODE`), 2026-10-24: fenced in 4 s, every API path and realtime 503, static pages 200; open again 15 s after the fence came down.
- [x] Backups (D28): the key (second copy made 2026-10-27), the locked bucket with its bucket-scoped token, the first backup copied, and a timed restore into a new Neon database (2026-10-25); the daily GitHub Actions backup and check active since 2026-10-27 (Recovery → Automated daily backup). Still to observe: the first scheduled 05:45 UTC check and 23:15 UTC backup. Original requirement: age identity created offline with a second copy; backup bucket with a lock rule and a bucket-scoped token; first `recovery backup` + `media-backup` run and copied; a restore into a new Neon database timed and recorded (the local drill passed 2026-10-22).
- [ ] Run migrations separately and confirm the rerun applies zero.
- [ ] Install all five runtime-only secrets through Cloudflare secret management.
- [ ] Confirm the R2 custom domain and immutable object responses.
- [x] Confirm the Resend sender/domain, then send one approved staging Order email. **Production email sending VERIFIED 2026-10-27 01:57:30 UTC** (owner-approved, no Order): a password reset requested on `specialfindslb.com` for the one Admin, to that Admin's own address. The app keeps the reset row only after Resend accepts the email and deletes it on a failed send; the row was kept (expiry 02:27:30 UTC). So the Worker's `RESEND_API_KEY` is the active sending-only key, and `orders@specialfindslb.com` sends through Resend. Order emails use the same transport and were shown on staging.
- [ ] Create the owner Admin with `npm run admin:create`; there is no default account.
- [ ] Check both health endpoints through the Worker and confirm one Admin realtime socket.
- [ ] Exercise login and Track Order rate-limit spoof cases through the Worker.
- [x] Move staging to its own Neon project, bucket and Access-gated host (WP1-B), verified 2026-10-24. The pre-WP1 Container application and Worker were deleted on 2026-10-23 (see Retiring a Container application).
- [ ] Enroll a second (backup) Access MFA authenticator; only Face ID on one phone is enrolled (2026-10-23). **Deferred by the owner 2026-10-27, with MFA on the provider accounts.**
- [x] Rotate the retained database, R2 and Resend credentials that the old staging Worker held: `neondb_owner` reset 2026-10-25; the R2 token and Resend key revoked 2026-10-27; the staging harness service token disabled 2026-10-27.
- [x] Edge (owner, verified 2026-10-27): minimum TLS 1.2; HSTS one month without subdomains or preload; No-Sniff; DMARC `p=none` with DKIM and SPF.
- [ ] Edge, still open (owner, dashboard): a www → apex Redirect Rule (301, path and query kept); a media `nosniff` Transform Rule; Web Analytics automatic setup off (or a CSP allowance, a release). Then `npm run check:public` must pass every check.
- [ ] Only then attach apex/`www` routes and make the approved DNS changes.

## Runbooks

### Production Admin sign-in (owner decision 2026-10-25)

`https://specialfindslb.com/admin` opens the app's own sign-in: username and password, no Cloudflare PIN, MFA or Access screen. Staging keeps its whole-host Access gate.

- **Sessions:** at most 6 h from sign-in, and 1 h without an authenticated request. Both are checked on every request from the session row, so a change of the limits, or a session issued under the earlier 7-day expiry, takes effect at once. An open Admin tab's socket closes (4401) at either limit and the page returns to sign-in with "Your session expired".
- **Kept:** sign-in limited per client (IPv4 address or IPv6 /64) and per username, 10 per 15 minutes; one generic error for a wrong username or password, with equal timing; a new session token at every sign-in; `__Host-` cookie, `Secure`, `HttpOnly`, `SameSite=Strict`; exact-Origin checks; step-up for account and new-order email changes; Sign out of all devices; security events and the failed sign-in alert.
- **Password reset:** the reply comes before any lookup, the same for every address. At most 3 reset emails per Admin per hour; beyond that, nothing is sent and the request is recorded (`password_reset_rate_limited`). Reset links expire after 30 minutes and work once.
- Turnstile is deferred.

**Cutover (controlled and reversible; each step needs the owner's authorization):**

1. Record the rollback pair, the live Worker version and the live image (Release rollback below).
2. Read back the production Access application "Special Finds admin" in the dashboard: its paths, its policies (expected: "Production Admin Owner" only), session duration and MFA settings. Stop if anything differs from the record in the security register.
3. Deploy (`npx wrangler deploy`) while Access still enforces at the edge. The release changes the image, so the one instance is replaced after the Worker goes live. Verify: `wrangler containers info` shows the new digest; health and readiness, storefront empty, checkout paused, every Admin path still challenged by Access, www redirect, canonical 404s, a `POST /graphql` answered 405, and the page's main script is the production bundle (about 466 KB, no `ComponentPreviewPage` chunk). Then record the release: `npm run recovery -- release-manifest --worker-version <id> --image <digest>`.
4. Add a temporary policy to the application: **Bypass**, Include **Everyone**, named "Temporary: public Admin sign-in (2026-10-25)". Access evaluates Bypass before Allow, so "Production Admin Owner" stays attached and unchanged for rollback. Bypassed requests are not in the Access logs: Admin sign-ins are then recorded only by the app's security events: the failed sign-in alert email, and the events themselves (Detection and alerts below).
5. In a private window: `/admin` shows the sign-in page directly; Admin and auth APIs without a session answer 401; the realtime upgrade without a session is 401; a forged Access header changes nothing. The owner signs in, checks Overview, Orders and the notification bell, then uses Sign out of all devices, which also ends any session from before the cutover.
6. Leave the Access application, the "Production Admin Owner" policy, the production `ACCESS_*` settings in `wrangler.jsonc` and the `ACCESS_ALLOWED_EMAILS` secret in place. Retiring them, or making the Bypass permanent, is a separate review.

**Status: cutover done 2026-10-25.**
- **Stage 1 (14:55 UTC):** release `4db1b7e` deployed while Access still enforced (Worker `dfa51e98`, image `sha256:1206b390…`). 21 of 21 post-deploy checks passed. Manifest: `release-manifest-production-dfa51e98.json`, kept with the deploy notes.
- **Stage 2 (owner, before 15:05 UTC):** the temporary Bypass policy was added. `/admin` opens the app's sign-in with no Cloudflare PIN or MFA, and the owner signed in.
- **Verification (15:00–15:11 UTC):**
  - unauthenticated, 37 of 37: every Admin and auth API 401 without a session, forged Access headers and a made-up cookie refused, realtime refused (401, and 403 from a foreign Origin), storefront public and empty, checkout paused, www redirect, 405 for scanner POSTs, production bundle without the Security section, staging still behind its own Access application;
  - `db:verify-runtime` PASS, and a read-only snapshot: production marker, checkout paused, no orders, products, categories, brands or emails, one Admin;
  - signed in, 31 of 31: Overview without the Security section, cookie `__Host-sf_admin` with 6 h left and no Access cookie, Admin APIs 200, realtime socket open through navigation, no console errors at 1440–390 px, and after sign-out 401, the replayed cookie refused, the socket closed with 4401.
- **Not shown on production:** a live new-order event (no orders may be placed; shown on staging with the same code) and the 1 h idle expiry in real time (enforced by the session query; covered by the tests).
- **Sessions:** a new session is stored with a 6.00 h lifetime. No session from before the cutover remained.

**Rollback:** remove the Bypass policy from the application **first**. Access enforces again at once (PIN and MFA) on every Admin path. Worker `342d3410` and earlier require an Access token on the Admin surface themselves, so rolling the Worker back while the Bypass is still in place would refuse every Admin request. If the Worker's own Access check is also needed, `npx wrangler rollback <version from step 1>`, which restores that version's code and secrets, then rerun the post-deploy checks (Access challenge on every Admin path, a forged assertion refused, `/ADMIN` refused). A Worker rollback leaves the new image running; restore the image too only if the Container itself fails (Release rollback below).

### Release rollback: the Worker and the Container image are separate

**Checked 2026-10-25** (read-only on Cloudflare, Cloudflare's documentation, the Wrangler 4.149 source and a local dry run; not yet rehearsed as a live rollback):

- **`wrangler rollback` does not restore the image.** It brings back an earlier Worker version: code, static assets, variables and secrets. Cloudflare: "Resources connected to your Worker will not be changed during a rollback." The Container application is such a resource. Only `wrangler deploy` rolls out an image, and a deploy without an effective container change starts no rollout. The 2026-10-23 rehearsal agrees: a rollback could not even recreate a deleted application.
- **Images stay in the registry until deleted** (`wrangler containers images list`). An image that is gone cannot be restored: never delete the previous release's image before the new release is accepted.
- **A registry reference deploys as given.** With `containers[].image` set to a registry reference, Wrangler builds and pushes nothing. The application already stores the digest form (`…@sha256:…`), which Wrangler set itself, so pinning by digest works with the default scheduling policy. A dry run of step 2 below with the live digest accepted the reference and built no image.
- **A deploy is not transactional.** The Worker version goes live first; the rollout then replaces the one instance: SIGTERM, the app drains for up to 10 s, a new instance starts. Until the rollout finishes, the new Worker can reach the old image. If the build, push or rollout fails, the new Worker stays live on the old image.

**Release record.** Before each production deploy, and again after it, record the pair:

```powershell
npx wrangler deployments list                                        # the Worker version
npx wrangler containers info a03006d8-560c-4767-a666-b97391b887e5    # configuration.image
```

**Public checks.** After every production deploy, and after any change to Cloudflare zone settings, run `npm run check:public` (`cloudflare/check-public.js`): 44 unauthenticated checks with no credentials and no data change; exit 1 on any FAIL. They cover:
- health, readiness, the storefront readable (settings, content, categories, brands, products; any number of each), and checkout in its expected state: open by default (live since 2026-10-27 02:10:55 UTC), or `npm run check:public -- --checkout paused` during a planned pause. A FAIL there means checkout changed unexpectedly: check the operator log and the `checkout_paused_changed` security events;
- the Admin surface (401 without a session, forged headers refused, realtime refused);
- www → apex with path and query kept: also for the root, a query string and static files, which Static Assets serves without running the Worker;
- canonical 404s, a 405 for scanner POSTs and the production bundle;
- HSTS and `nosniff` on the site, `nosniff` on the media host and no injected third-party script;
- staging still behind its own Access application.

Releases up to `ce031b0` ran 37 of these from a local script, which missed the www root. First run in the repository (2026-10-27): 38/44, the 6 failures being the open edge items in the launch checklist.

**Live since 2026-10-27 (about 01:05 UTC):** release `ce031b0` (no Checkout card in Store Details), the Container application at version 4.
- Worker version `de8200e8-a42a-4f57-b142-62092e4c4332`.
- Image `registry.cloudflare.com/c9d5adc4b36897de692b3cdc3192a540/special-finds-backendcontainer@sha256:b74ddc4408edd04cff79547a7d1c892f5ab46099daa51d515e1ac45b598cf439`.
- Since `e753b40` it changes, in the running app, only the Store Details card removal and a clearer error for an invalid URL setting. The backup tool's off-site commands are in the image but not used by the app.
- Manifest `release-manifest-production-de8200e8.json`.
- Before the deploy, the owner re-paused checkout (2026-10-27 00:58:00 UTC). It had been resumed through the card at 00:48:45.
- After the deploy: 37 of 37 public checks passed; checkout paused; the live Admin code has no checkout control.

**Previous release, the first rollback target** (it brings the Checkout card back): `e753b40` (the favicon), live 2026-10-27 until about 01:05 UTC.
- Worker version `38d2257c-9487-45a2-b159-6103d98b968d`.
- Image `registry.cloudflare.com/c9d5adc4b36897de692b3cdc3192a540/special-finds-backendcontainer@sha256:62e355a1f224b4bfb97dfcdf135dd2447021367b81f85494c71934968618344f`.
- Manifest `release-manifest-production-38d2257c.json`.

**Second rollback target:** `4db1b7e`, live 2026-10-25 14:55 UTC to 2026-10-27, without the favicon.
- Worker version `dfa51e98-b6c2-4643-abe6-4629019ac733`.
- Image `registry.cloudflare.com/c9d5adc4b36897de692b3cdc3192a540/special-finds-backendcontainer@sha256:1206b390c6c8cddb1059e7cbad17a800ef5b0450d52692b30857f9e6e5b54da9`.
- Manifest `release-manifest-production-dfa51e98.json`. Its `uncommittedChanges: true` (in both manifests) is only an untracked export folder, outside every build.

**Earlier release, never without removing the Bypass first:**
- Worker version `342d3410-849e-434a-a3d9-5459ff964f7b`.
- Image `registry.cloudflare.com/c9d5adc4b36897de692b3cdc3192a540/special-finds-backendcontainer@sha256:794c03eb899be875eb26d18e353c4ad17e4b89072135a5cfef586de906fc30a7`, pushed as tag `342d3410`; the registry resolves the tag to this digest.
- It has no release manifest.
- It ships the development frontend bundle and body-parser 2.3.0, and requires Access in front of the Admin (Production Admin sign-in → Rollback).

**Roll back the Worker only** (seconds): `npx wrangler rollback <Worker version>`. Use it when the Worker misbehaves and the Container is healthy: the Container keeps running the new image.

**Restore the previous image** (the new Container does not start, fails its health checks or misbehaves):

1. Copy `wrangler.jsonc` to `wrangler.image-restore.jsonc` in the repository root; don't commit it. In the copy, change only the production `"image": "./Dockerfile"` (the first one; staging's is under `env`) to the recorded digest reference.
2. `npx wrangler deploy --config wrangler.image-restore.jsonc`. The rollout puts the instance back on the old image, without building or pushing. This deploy also uploads this checkout's Worker as a new version.
3. `npx wrangler rollback <recorded Worker version>`. The Worker is then exactly the earlier release (code, assets, secrets); the rollback leaves the restored image in place.
4. Verify: `wrangler containers info` shows the recorded digest; `/api/v1/health/live` and `/api/v1/health` answer 200; the storefront loads; checkout is still paused. Delete the copy.

Between the 2026-10-25 releases there is no migration, so either image runs against the current database. An older image brings back the older dependencies and session rules: roll forward with a fix as soon as possible, and sign out all devices after any rollback. If the registry image is lost, a rebuild from the earlier commit gets a new digest (`npm ci` and the build are not byte-reproducible); it is a fallback, not the same release.

### Recovery: backups, restore and rollback (security sweep WP7)

**Neon stays on the Free plan (owner decision 2026-10-23).** No paid upgrade or new spending is approved. On Free, Neon's own recovery is instant restore inside a history window of **up to 6 hours, capped at 1 GB of changes**: a busy period can shorten it. A longer window (the 7-day target) is **deferred** until a paid plan is approved, and Neon's spending notifications and consumption quotas are not part of this setup. Free has its own hard limit instead: 100 CU-hours a month per project, after which that project's compute is suspended until the next month. Neon Free does not make the deployment cost-free: Cloudflare Workers, Containers and R2 bill or meter separately under the account's own plan. Independent encrypted backups, isolation and restore verification remain requirements whatever the plan.

**Proposed recovery targets** (not yet demonstrated on the providers; owner acceptance pending, D27/D28).

| | Database | Media | Configuration |
|---|---|---|---|
| Method | Neon instant restore (Free: up to 6 h, 1 GB of changes) + daily encrypted `pg_dump` off Neon | Daily incremental copy of every `media_files` object, never deleting | Git (code, `wrangler.jsonc`, migrations) + release manifest per deploy; secrets inventory (names only; values in the owner's password manager); exported DNS records; Access app and policy settings; Resend domain records; Neon settings |
| RPO | Minutes, inside the Free history window; otherwise up to 24 h (the last daily archive) | 24 h for new objects; 0 for anything already copied (copies are never deleted) | Per change |
| RTO | 1 h (history restore) / 4 h (archive restore) | 8 h | 4 h |
| Verification | Every run: `pg_restore --list`, SHA-256 of dump and archive, row counts in the manifest. Monthly: `npm run drill:restore` locally; quarterly: a restore into a new Neon database | `recovery media-verify` against the copy | Quarterly review |

**Demonstrated so far: local only** (`npm run drill:restore`, disposable Docker PostgreSQL 18.4, age 1.2.1, 2026-10-23). For a small fixture the recovery work took about 3 s (restore 2.0 s, migrate 0.1 s, post-restore 0.04 s, smoke 0.9 s). Every check passed: the archive is ciphertext, row counts match, the marker is restored, no migration is pending, the quarantine applied, integrity is clean, media verified, checkout refused, Admin sign-in works, no email sent. Tampered archives, the wrong key and non-empty targets were refused with nothing restored. **Not yet demonstrated:** a Neon history restore, and the fence below on production (rehearsed on staging 2026-10-24).

**Production backup and restore drill, 2026-10-25: passed.**
- **Backup:** `special-finds-2026-10-25T15-39-22-278Z.dump.age` (126,183 bytes) and its manifest. `pg_dump` 18.6 over `verify-full`, encrypted to the existing age key. Contents: 25 tables, 30 rows, 22 migrations. The production media bucket was empty, so there was nothing to copy.
- **Verified locally:** the archive and dump SHA-256 match the manifest; there is no plaintext inside; it decrypts with the stored key (in memory); `pg_restore --list` shows 266 entries.
- **Copied** to `special-finds-backups/db/`, with an upload that refuses to replace an object and SHA-256 checked by R2. Sizes and hashes were read back.
- **Lock:** `retain-35-days` refused a rewrite of the uploaded manifest and the deletion or overwrite of a sentinel object (409 `ObjectLockedByBucketPolicy`). The sentinel `lock-check/sentinel-2026-10-25T15-51-42-887Z.txt` stays in the bucket for 35 days.
- **Restore:** from the R2 copy into a new empty database `restore_drill` on a temporary branch of `production` (`restore-drill-2026-10-25`). The restore checked the archive and dump hashes and all 25 row counts. Then:
  - `db:migrate` applied 0 and re-granted `sf_runtime` (1.9 s);
  - `post-restore` deleted 1 session, held 0 emails, kept checkout paused, and found no integrity problems (2.6 s);
  - `facts` showed 22 migrations and the `production` marker, with the counts equal to the manifest except sessions 0 and events +1.

  Each step ran through a guard that refused any database other than the drill target. Our steps took about 10 s, well inside the 4 h archive RTO. Production, staging and the pre-launch backup branch were not touched.
- **Cleanup:** the owner deleted the branch and its credentials file.

**Prerequisites found in the drill:**
- `pg_dump` and `pg_restore` verify Neon's certificate against libpq's default root file. On Windows that is `%APPDATA%\postgresql\root.crt`; it holds ISRG Root X1. The tools refuse inherited `PG*` settings such as `PGSSLROOTCERT`.
- `AGE` must name the age executable when it is not on `PATH`; it accepts one executable, without arguments.
- Clear any `DATABASE_URL` in the shell first: `node --env-file` does not replace a variable that is already set.
- `restore` asks you to retype the target, so it needs an interactive terminal.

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

**Automated daily backup (GitHub Actions; approved 2026-10-27).** The workflow `.github/workflows/backup.yml` calls `backup-run.yml` on a GitHub-hosted runner, so the owner's machine can be off.

**Active since 2026-10-27.** The production backup runs daily at 23:15 UTC, and a check runs at 05:45 UTC. Both need the repository variable `PRODUCTION_BACKUPS_ENABLED=true` (set) and `main`. If the variable is removed or changed, scheduled and manual production runs fail visibly (the "not active" job) instead of silently skipping. `server/tests/backup-workflow.test.js` pins which cron does what.

**First automated production backup** (manual run #4, 2026-10-27, 1 min 6 s), checked independently:
- `db/special-finds-2026-10-27T00-37-52-477Z.dump.age` (126,216 bytes) and its manifest, in `special-finds-backups`;
- the archive matches its manifest, is ciphertext to the backup key, and decrypts (in memory) to the manifest's dump hash;
- `pg_restore --list` shows 266 entries; dumped by `pg_dump` 18.6;
- an overwrite was refused by the lock (409).

Earlier runs failed before writing anything because of secrets pasted with their `NAME=` prefix. The tools now name such a setting without echoing it.

**Owner decision 2026-10-27:** no staging backup bucket and no GitHub staging run, because the staging role checks and an encrypted staging dump passed locally. The workflow's staging job is unused.
- **Run:** `recovery backup` with the PostgreSQL 18 client and `age` (both pinned by hash), then `offsite-upload` and `offsite-media`, then `offsite-verify`.
- **Freshness check:** a second schedule at 05:45 UTC runs only `offsite-verify`. It fails if the newest backup is over 26 h old or does not match its manifest, or if the backup bucket passes 8 GB (80% of R2's free 10 GB).
- **Failure visibility:** GitHub emails the account that last changed the workflow's schedule (the owner, `Aliilamaa`, who pushed the activation) when a scheduled run fails. Keep Settings → Notifications → System → Actions set to email, failed workflows only. A missed or failed nightly backup also fails the 05:45 UTC check, which sends its own email. Every run's summary shows the newest backup's age and the bucket's use of the free tier.
- **Not covered:** if GitHub stopped running schedules altogether, nothing would email. An independent heartbeat is a later, optional step.
- **Manual run:** Actions → backup → Run workflow (environment production; backup, or verify only).

*Setup, owner only, values never in Git or chat:*
1. **Read-only database role**, staging first, then production. As the operator, in psql or Neon's SQL Editor on the branch:
   ```sql
   CREATE ROLE sf_backup LOGIN NOINHERIT CONNECTION LIMIT 2;
   ALTER ROLE sf_backup SET default_transaction_read_only = on;
   GRANT CONNECT ON DATABASE neondb TO sf_backup;
   GRANT USAGE ON SCHEMA public TO sf_backup;
   GRANT SELECT ON ALL TABLES IN SCHEMA public TO sf_backup;
   GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO sf_backup;
   ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public GRANT SELECT ON TABLES TO sf_backup;
   ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public GRANT SELECT ON SEQUENCES TO sf_backup;
   ```
   Then give it a password as for `sf_runtime` (The runtime password): the throwaway `DO` statement, then a console reset.
   - Its URL: the direct host, `sslmode=verify-full`, `channel_binding=require`.
   - It cannot write, change the schema or administer anything. `sf_runtime`'s startup check ignores other roles.
   - Each new migration's tables are covered by the default privileges, since migrations run as `neondb_owner`.
2. **R2 tokens** (Cloudflare → R2 → Manage API tokens):
   - "GitHub backups": Object Read & Write, `special-finds-backups` only. It is separate from the laptop token, so either can be revoked alone.
   - "GitHub media read": Object Read only, `special-finds-media-production` only.
3. **Staging bucket:** a separate `special-finds-backups-staging` (R2, same free tier) with its own Object Read & Write token, so no staging credential can reach a production backup. Its copies sit under `staging/`, and the upload refuses a manifest whose marker does not match the environment.
4. **GitHub** → the repository → Settings → Secrets and variables → Actions. GitHub Free has no environments for private repositories, so these are repository secrets with a prefix:
   - secrets: `STAGING_BACKUP_DATABASE_URL`, `STAGING_OFFSITE_R2_ACCESS_KEY_ID`, `STAGING_OFFSITE_R2_SECRET_ACCESS_KEY`, then for production `PRODUCTION_BACKUP_DATABASE_URL`, `PRODUCTION_OFFSITE_R2_ACCESS_KEY_ID`, `PRODUCTION_OFFSITE_R2_SECRET_ACCESS_KEY`, `PRODUCTION_MEDIA_SOURCE_R2_ACCESS_KEY_ID`, `PRODUCTION_MEDIA_SOURCE_R2_SECRET_ACCESS_KEY`;
   - variables: `R2_ACCOUNT_ID`, `AGE_RECIPIENT` (the `age1…` public key), `STAGING_OFFSITE_R2_BUCKET`, `STAGING_DATABASE_ALLOWED_HOSTS`, `PRODUCTION_OFFSITE_R2_BUCKET` (`special-finds-backups`), and finally `PRODUCTION_BACKUPS_ENABLED`.

   **Separation:** each job passes only its own environment's secrets to `backup-run.yml`, which cannot see the others; inside it each secret reaches only the step that needs it. **Trade-off of repository secrets:** any workflow on any branch of this repository could read them, so the repository must keep a single owner with write access, and no workflow runs on pull requests.

*Cost safeguards (target: no charge):*
- **GitHub Free:** 2,000 Linux minutes a month for private repositories, and the workflow uses about 120. Keep the Actions budget, or spending limit, at $0, or no payment method on the account, in GitHub's billing settings: then a run past the quota is refused, not billed. Check the Actions usage on the same page monthly. The workflow uploads no artifacts, and its npm cache is free.
- **Neon Free:** no payment method, so the plan has hard limits. A nightly read wakes the compute for a few minutes, well under 1 of the 100 CU-hours a month.
- **R2:** about 0.13 MB a day against 10 GB free; operations are in the dozens against millions free. The daily check fails at 8 GB. The account is on Workers Paid, so R2 is billable past its free tier: enable Cloudflare → Notifications → Billing (usage-based billing) alerts. The 35-day lock keeps every object at least that long; no lifecycle rule is needed at this size.

**Release manifest.** Before each deploy, `npm run recovery -- release-manifest --worker-version <id> --image <digest>` (the IDs from the deploy output). It records the commit, every migration by hash, and the `wrangler.jsonc`, lockfile and Dockerfile hashes. Keep it with the deploy notes: a rollback may only go to a release whose code supports the current migration head.

**Every restore is fenced outside the database.** A restored database brings back its own past: checkout open, old Admin sessions valid, unsent email pending. A pause or a hold stored in the database is undone by the restore itself, so the fence is configuration. With `MAINTENANCE_MODE=on`:

- The Worker answers every API request and WebSocket upgrade with 503 before the Container. The one exception is `/api/v1/health/live`, which passes through.
- The Container opens no database connection, starts no email dispatcher or realtime, and refuses upgrades.
- Static pages still load. The storefront shows its unavailable message.

1. **Fence up.** Set `MAINTENANCE_MODE` and `EMAIL_DELIVERY` to `on` and `disabled` in `wrangler.jsonc` and deploy, and record it in the release manifest. (`npx wrangler deploy --var MAINTENANCE_MODE:on --var EMAIL_DELIVERY:disabled` works too, but the next deploy without the same `--var` lowers the fence again.)
2. **Verify the fence before touching the database.**
   - Any other API path answers 503 `maintenance` (from the Worker, within seconds).
   - Request `GET /api/v1/health/live` every few seconds until it answers `{"status":"ok","maintenance":true}`. The first request after the deploy fails (the Container's object resets); the old instance is then stopped and a fenced one starts. An old instance answers without `maintenance`. Rehearsed: 11 s.
   - Open Admin sockets end when the object resets or the old instance stops (1006 or 1001 in the rehearsal).
   - `wrangler containers instances` is not evidence here: its instance record outlives process restarts.
3. Record the restore point and the reason.
4. **Restore** (paths below). If the database changed, point the Container's `DATABASE_URL` at the restored one while still fenced.
5. **Quarantine and verify, still fenced:**
   - `npm run recovery -- post-restore`. In one transaction it deletes every Admin session and reset link, holds every unsent email, pauses checkout and records `database_restored`. It then checks the migration head and runs the integrity SQL, and exits 1 with the problems if any remain.
   - Revoke Cloudflare Access sessions (Zero Trust → My Team → Users → Revoke session).
   - `npm run recovery -- media-verify --manifest <name>.manifest.json` (live bucket). Copy missing objects back from the media copy.
   - Reconcile Orders placed after the restore point from the Admin new-order emails and the Resend log; re-enter them by hand if needed.
6. **Fence down, one step at a time.**
   - Deploy the current patched release (never an older, vulnerable one) with `MAINTENANCE_MODE=off` and `EMAIL_DELIVERY=disabled`.
   - Sign in (old sessions are gone) and check Orders and Inventory. Checkout stays paused: post-restore paused it.
   - Review held emails (`npm run email:list`). Release the ones still worth sending (`npm run email:release -- --ids 12,13`; anything older than 24 h expires instead) and cancel the rest.
   - Deploy with email delivery on.
   - Resume checkout (Checkout pause and resume, below).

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

**Rehearsed on Cloudflare on 2026-10-23** (a disposable Worker running this repository's Worker entry and `BackendContainer` with a dummy app image and dummy credentials, `workers.dev` behind a random path key; deleted afterwards). A watcher requested `/api/v1/health/live` and one API path every 10–15 s and held an Admin realtime socket:
- **The Worker side applies within seconds.** The API answered 503 before Wrangler returned, and no API request passed the fence in any fenced window.
- **Before the fix, the Container side did not.** A variable or secret change does not reach a running Container, and Durable Objects take a new Worker version deferred, up to 5 minutes (Wrangler's default `deferred 300s`; observed 4 min 50 s). Through a whole 4-minute fence window the old, unfenced instance kept answering the liveness probe and its socket stayed open.
- **With the configuration check (`cloudflare/worker.js`),** the switch happens on the first request after the change:
  - fence up with an open socket: socket closed and a fenced instance answering in 11 s;
  - fence down: 15 s;
  - a secret change (`wrangler secret put`): the socket closed and the new instance carried the new credential within 16 s;
  - a code-only deploy with the same values kept the running instance.
- **`--var`:** it sets the value for that version only; a later deploy without it uses the file's value again.
- **Non-interactive shells:** Wrangler answers its own "cannot be undone" and rollback prompts with yes. Run destructive commands only by hand.
- **Still to see on real staging:** a rollout that changes the image. The documentation describes SIGTERM, then up to 15 minutes before SIGKILL.

**Restore paths.**

- **Inspect a past state (always first):** Branches → New branch → parent `production` → a point before the incident. Connect it with the SQL Editor or a throwaway local `DATABASE_URL`; production is untouched. Delete the branch afterwards.
- **A. Accidental row deletion:** inspect as above, export only the affected rows, re-insert them into `production` in a transaction. Rolling the whole database back would also discard every later Order.
- **B. Bad migration:** prefer a forward-fix migration (applied migrations are checksummed and cannot be edited). Otherwise restore as in C.
- **C. Corruption or loss, inside the history window** (Free: up to 6 h and 1 GB of changes): `production` → Backup & Restore → Restore from history → timestamp. Neon keeps the pre-restore state as `production_old_<timestamp>`; the connection string is unchanged. Then steps 5–6 above.
- **D. Off-Neon archive:** create a **new, empty** database (or Neon project/branch); never restore over the retained or production database. With `DATABASE_URL` pointing at it (operator, direct host):
  `npm run recovery -- restore --archive <name>.dump.age --manifest <name>.manifest.json --identity <key file>` asks you to retype the target host and database, refuses a non-empty target, the source database, or any checksum mismatch, and compares every table's row count with the manifest. Then `npm run db:migrate` (applies nothing, re-grants the runtime role: the dump carries no privileges) and the quarantine (step 5 above). A restore into a new Neon project needs the `sf_runtime` role there first. Bootstrap refuses a non-empty database, so as the operator run `CREATE ROLE sf_runtime LOGIN`, give it its password as in "The runtime password" above, then run `db:migrate`, which reconciles and verifies the grants.


**Media.** R2 has no versioning, and a deleted object is gone. Objects are immutable (a new upload gets a new key) and are only deleted when nothing references them, so the media copy, which never deletes, holds every object any backup can reference as long as `media-backup` runs after each database backup. Objects uploaded and deleted between two runs can be lost; that is the 24 h media RPO. Keep originals of product photos outside R2 as a further fallback.

### Checkout abuse (security sweep WP3)

Limits (owner decisions 2026-10-22, `shared/limits.js`): per client (one IPv4 address or one IPv6 /64) 10 checkout attempts per 10 minutes, every attempt counted, before the request body is read; 60 per 10 minutes for the whole store; at most 3 Orders per mailbox and 3 per phone number in 24 hours (case, `+tags` and Gmail dots count as the same mailbox); at most 20 lines and 5 units per line. The attempt limits are held in memory by the single Container instance (`max_instances: 1`), so they apply store-wide but reset when it restarts; the per-contact caps live in the database. Shoppers see a plain message and keep their cart.

- **Review Orders:** review Pending orders before confirming. Ordinary cancellation releases the reservation, records Admin status history, and sends a customer cancellation email. Single and bulk spam-cancellation actions have been retired.
- **Verified Whish transfers (Admin only):** after confirming an unpaid Order, choose Record Whish payment. Verify receipt of the full Order total and enter the unique transfer reference before choosing Record verified payment. One payment per Order; references cannot be reused. Recording includes the payment in revenue without changing stock or order status. Dispatch does not charge COD for an Order already paid through Whish; a failed delivery restores stock and keeps that Whish payment recorded. Checkout remains COD-only.
- **Under attack:** pause checkout (below). Browsing and carts keep working, new Orders are refused (503), placed Orders are unaffected. Resume when the alert clears.
- **Checkout pause and resume** (owner decision 2026-10-27: no Admin control; the Store Details Checkout card was removed). The backend switch is unchanged: the 503 `checkout_paused` refusal, the storefront notice, and `PUT /api/v1/admin/checkout`, which needs an Admin session and records `checkout_paused_changed`. As the operator, in Neon's SQL Editor on the `production` branch:
  ```sql
  UPDATE store_settings SET checkout_paused = true WHERE id = 1;   -- pause; false to resume
  SELECT checkout_paused FROM store_settings;
  ```
  It takes effect on the next order attempt. A change made in SQL is not a security event, so note it with its reason in the deploy notes.

  **Operator log** (SQL changes; not security events):
  - **2026-10-27 02:10:55 UTC: checkout RESUMED** (`checkout_paused` true → false), explicitly authorized by the owner for the launch. Run as the operator (`neondb_owner`) on `ep-bold-field-balnnwf0/neondb` after checking the host, the database, verified TLS and the `production` marker. One transaction, row 1 only, committed only because exactly that row changed and no other column did (`updated_at` set by its trigger). Verified: the database (read as `sf_runtime`) and `GET /api/v1/storefront` both show checkout open; readiness `database: ok`; Worker `de8200e8` unchanged. Last audited change before it: the owner's pause through the Admin, 00:58:00 UTC.
  - `npm run check:public` now expects checkout open and allows a populated storefront (44/44 at 02:14 UTC; with `--checkout paused` it fails on the checkout check, as intended).
- **Stock:** reservations do not expire (D25). After cancelling fake Orders, check Inventory for anything still reserved.
- **Products:** an ordered Product can only be archived (D26).

### Detection and alerts (security sweep WP6)

Three signals are counted against their thresholds (last hour). Crossing a threshold sends one alert email per hour to every enabled Admin; the email lists the next steps. The Admin has no in-app view of them: the Overview's Security card was removed (owner decision 2026-10-25). To review the events, in Neon's SQL Editor on the `production` branch:

```sql
SELECT occurred_at, event, outcome, ip_prefix FROM security_events ORDER BY occurred_at DESC LIMIT 50;
```

| Signal | Threshold | First steps |
|---|---|---|
| Failed sign-ins, password confirmations and reset attempts | 10 / h | Review events; if not yours: reset the Admin password, Sign out of all devices; on production, remove the temporary Bypass policy so Access protects the Admin again (Production Admin sign-in → Rollback) |
| Checkout attempts refused by a limit: every refusal by the attempt limits (counted in memory by the single instance, so a restart resets it) plus every per-contact cap refusal (stored events). The event log keeps one row per client per window | 20 / h | Review Pending Orders before confirming; ask the operator to pause checkout if it continues |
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

**Taking an image down.** Media URLs are cached at Cloudflare's edge as immutable for a year. A deleted object keeps loading at its old URL until that cached copy expires or is evicted. On staging (2026-10-24), the deleted image's URL still answered 200 (`cf-cache-status: HIT`) while R2 itself was empty. To remove an image at once, for example a photo uploaded by mistake:
1. Delete it through the Admin.
2. Purge its exact URL: Cloudflare → the zone → Caching → Configuration → Purge Cache → Custom Purge → URL.
3. Check the URL now answers 404.

### Integrity check (read-only)

`server/recovery/integrity.sql` is the single definition. Paste it into the Neon SQL Editor on any branch, or run `npm run recovery -- integrity` (exit code 1 on any problem). Every returned row is a problem except the `info:` rows. Post-restore and the restore drill run the same file.

### Mandatory product Brand and Category — local release preparation

Product creation and full saves now require both existing references. The editor keeps a new product local until its first valid Save; the API creates that aggregate atomically. Inventory adjustments, thresholds, reads and archive/draft operations retain their own contracts. Activation also requires both references. Archived references remain valid for editing; dependency checks and existing RESTRICT foreign keys prevent deletion while any product uses them.

Existing null values are not backfilled, hidden or automatically reassigned. A legacy product remains readable and its inventory manageable, but its next full save requires the Admin to select both references. No NOT NULL migration is included. Before a controlled release, audit production read-only and review any results with the owner:

```sql
SELECT p.status, count(*) AS products,
       count(*) FILTER (WHERE b.id IS NULL) AS missing_or_invalid_brand,
       count(*) FILTER (WHERE c.id IS NULL) AS missing_or_invalid_category
FROM products p
LEFT JOIN brands b ON b.id = p.brand_id
LEFT JOIN categories c ON c.id = p.category_id
GROUP BY p.status ORDER BY p.status;
```

This query does not change records. Production counts have not been audited by this local correction. Deploy frontend and backend together: older cached clients that create a bodyless blank draft will now receive validation errors and need a page refresh.
