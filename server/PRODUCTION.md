# Production operations

Special Finds production is prepared for Cloudflare but has not been deployed. A workers.dev-only staging Worker and Container are deployed; the apex and `www` domains, DNS, production routes, production Worker, and production secrets remain intentionally untouched until the full audit and final security sweep are complete.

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

Neon Free allows 100 CU-hours a month (about 400 hours of 0.25 CU) and suspends the compute for the rest of the month when they run out. Neon scales to zero only after 5 minutes with no queries; idle pooled connections do not keep it awake. Therefore:

- the email dispatcher has no fixed poll: it queries at start, when an Order enqueues email, and when a retry or lease is next due;
- the pool keeps idle connections for 4 minutes (a new TLS connection costs ~5 round trips) and closes them before Neon suspends;
- a visible Admin tab re-checks its session every 30 s over the realtime socket and keeps the compute awake; a hidden tab closes its socket. Close Admin tabs that are not in use.

The first request after 5 idle minutes waits for Neon to resume (a few hundred milliseconds). Check Neon's Usage page weekly after launch; move to a paid plan before the allowance runs out.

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

The Worker passes only the explicit contract above plus `PORT=3000` to the Container. It never passes `TEST_DATABASE_URL` or arbitrary Worker environment values. `DATABASE_URL` remains a normal Neon PostgreSQL TLS URL and the app retains its own `pg` pool; Hyperdrive is not configured. R2 remains the existing server-side S3 adapter. Resend remains the existing outbox transport, and no browser receives either service's credentials.

### TRUST_PROXY and client IP

`TRUST_PROXY=1` was verified on the deployed staging Worker and Container on 2026-10-11. The privacy-safe diagnostic observed one Worker-created forwarded address, one Express `req.ips` entry, `req.ip` resolving to that forwarded identity, and a different Container socket address. Normal traffic and separate client attempts to supply `X-Forwarded-For` and `Forwarded` produced the same structure. The temporary diagnostic was removed after measurement.

At the edge, the Worker deletes incoming `Forwarded` and `X-Forwarded-For`. It then creates a one-address `X-Forwarded-For` value only from Cloudflare's edge-owned `CF-Connecting-IP`; if that header is absent, it sends no forwarding identity. Express therefore trusts exactly the one Worker-to-Container proxy hop. A browser-supplied forwarding chain cannot become the login or Track Order rate-limit identity. Configuration still accepts only integer hop counts from 0 through 5; never use `true`.

Attaching `specialfindslb.com` later changes the public route into the Worker, not the Worker-to-Container hop or this header-rebuilding code, so the verified value remains `1` for production. Smoke-test the production hostname after attachment to catch routing/configuration drift, but a different hop count is not expected from the hostname change itself.

## Browser security and caching

`public/_headers` is copied into `dist` by Vite and applied by Cloudflare Static Assets. It sets CSP, `nosniff`, `no-referrer`, frame denial, and a restrictive permissions policy. The CSP allows:

- same-origin scripts, API fetches, assets, and forms;
- the exact production `wss://specialfindslb.com` realtime endpoint;
- `media.specialfindslb.com` images plus `data:` CSS images and `blob:` Admin upload previews;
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

Wrangler builds Vite `dist`, builds the Container, and serves the Worker locally on port 8787. `.dev.vars` is ignored by Git and Docker. The example disables Resend and R2 so local verification sends no email and touches no production storage. Delete the local file when finished. Docker was not available during preparation, so this end-to-end path still must be executed on a Docker-capable machine.

## Later deployment commands — do not run yet

After the full audit, security fixes, Docker test, and staging `TRUST_PROXY` verification:

```powershell
npm ci
npm run build
npm run test:cloudflare

npx wrangler secret put DATABASE_URL
npx wrangler secret put R2_ACCOUNT_ID
npx wrangler secret put R2_ACCESS_KEY_ID
npx wrangler secret put R2_SECRET_ACCESS_KEY
npx wrangler secret put RESEND_API_KEY
npm run db:migrate
npx wrangler deploy
```

The last command is documentation only and was not executed while preparing this configuration. The config has no routes, so a later deployment still does not attach `specialfindslb.com` or `www.specialfindslb.com`. Add those routes and change DNS only after the release is approved. Attach `media.specialfindslb.com` directly to the R2 bucket; do not proxy normal media through the application Worker.

## Launch checklist

- [ ] Complete the full system audit and final security sweep; fix and retest findings.
- [ ] Build/test the image with Docker; verify live/readiness, WebSocket upgrade, and SIGTERM using isolated resources.
- [x] Verify the Worker-to-Container forwarding topology in staging and commit numeric `TRUST_PROXY=1`.
- [ ] Confirm Neon Frankfurt backups, point-in-time recovery, TLS connection string, and restore drill.
- [ ] Run migrations separately and confirm the rerun applies zero.
- [ ] Install all five runtime-only secrets through Cloudflare secret management.
- [ ] Confirm the R2 custom domain and immutable object responses.
- [ ] Confirm the Resend sender/domain, then send one approved staging Order email.
- [ ] Create the owner Admin with `npm run admin:create`; there is no default account.
- [ ] Check both health endpoints through the Worker and confirm one Admin realtime socket.
- [ ] Exercise login and Track Order rate-limit spoof cases through the Worker.
- [ ] Stop the staging Worker/Container or point it at an isolated Neon branch. Staging shares `special-finds-media`, and if it shares the production database, its email dispatcher can send production Order emails with workers.dev links, and its in-process login limit adds a second attempt budget.
- [ ] Only then attach apex/`www` routes and make the approved DNS changes.

## Runbooks

### Database restore

Neon keeps change history for the project's history window (Settings → Postgres; plan-dependent). Always inspect on a new branch first; never restore `production` in place until the target time is confirmed.

- **Inspect a past state (always first):** Branches → New branch → parent `production` → past point in time (timestamp before the incident). Connect that branch with the SQL Editor or a throwaway local `DATABASE_URL`; production is untouched. Delete the branch afterwards.
- **A. Accidental row deletion:** inspect as above, export only the affected rows from the branch, and re-insert them into `production` inside a transaction. Rolling the whole database back would also discard every later Order.
- **B. Bad migration:** stop writes, then confirm the pre-migration timestamp on an inspection branch. If a forward-fix migration is safe, prefer it; `schema_migrations` checksums forbid editing an applied file. Otherwise use the full restore below.
- **C. Corruption/loss:** full restore. Rolling `production` back to an earlier time discards every later write.
  1. Take the app out of rotation so nothing writes.
  2. `production` → Backup & Restore → Restore from history → timestamp. Neon keeps the pre-restore state as `production_old_<timestamp>`, and the connection string is unchanged.
  3. Run `npm run db:migrate` and expect zero new migrations.
  4. Confirm `/api/v1/health` returns 200.
  5. Spot-check recent Orders, Inventory, and Revenue in Admin.
  6. Put the app back in rotation.

Media is not covered: R2 has no versioning or soft delete, and `special-finds-media` has no lock rules. A deleted object is gone. Keep originals of product photos outside R2.

### Email

Orders do not depend on email delivery. Resend failures leave outbox messages Pending for retry or Failed after the existing limit. Do not hand-edit outbox rows. The outbox key is the Resend idempotency key. Investigate the existing safe codes (`resend_unauthorized`, `resend_sender_rejected`, `resend_rate_limited`, `resend_quota_exceeded`, `resend_unavailable`, `resend_unreachable`, and `transport_timeout`) without logging the API key.

### Realtime

The bell is eventually correct over HTTP; the socket only asks the browser to refetch. Check the exact path, `Upgrade` forwarding, session cookie, and exact Origin. A 401 means the session is invalid and a 403 means the Origin failed. The Worker adds no alternate token or authorization path.

### Media

Uploads remain Admin browser to protected Express API to R2. Public DTO URLs use `https://media.specialfindslb.com/<opaque-key>`. There are no browser R2 credentials, presigned upload flow, or upload CORS requirement. If an object write succeeds but its database insert fails, the existing adapter attempts cleanup and logs only the safe `media_cleanup_failed` code if cleanup also fails.

Uploads are stored at most 1600 px on the long edge (the PDP gallery is at most 448 CSS px wide), after EXIF orientation. Only a Product hard delete removes media, and never one an order line still references (`order_items.image_file_id`, RESTRICT), so historical Order and email thumbnails keep working; an abandoned upload or a replaced brand logo or category image stays in R2 and `media_files` (counted by the integrity check below). R2 deletion cannot be undone, so there is no automatic sweeper.

### Integrity check (read-only)

Paste into the Neon SQL Editor. Every returned row is a problem except the `info:` rows.

```sql
-- Special Finds read-only integrity check (no writes). Every row returned is a problem, except the
-- 'info' rows at the end. Safe to paste into the Neon SQL Editor on any branch.
WITH payments AS (
  SELECT order_id,
         count(*) FILTER (WHERE kind = 'payment') AS paid_rows,
         count(*) FILTER (WHERE kind = 'reversal') AS reversal_rows,
         min(method) FILTER (WHERE kind = 'payment') AS paid_method
  FROM payment_transactions GROUP BY order_id
), latest_movement AS (
  SELECT DISTINCT ON (variant_id) variant_id, stock_after
  FROM stock_movements ORDER BY variant_id, created_at DESC, id DESC
)
SELECT 'order payment state' AS check, o.id::text AS ref, o.status || '/' || o.payment_status || '/' || o.payment_method AS detail
FROM orders o LEFT JOIN payments p ON p.order_id = o.id
WHERE NOT (
     (o.status IN ('pending_confirmation', 'cancelled') AND o.payment_status = 'unpaid' AND COALESCE(p.paid_rows, 0) = 0)
  OR (o.status = 'confirmed' AND ((o.payment_status = 'unpaid' AND COALESCE(p.paid_rows, 0) = 0)
                               OR (o.payment_status = 'paid' AND o.payment_method = 'whish' AND p.paid_rows = 1 AND p.paid_method = 'whish')))
  OR (o.status = 'out_for_delivery' AND o.payment_status = 'paid' AND p.paid_rows = 1 AND COALESCE(p.reversal_rows, 0) = 0 AND p.paid_method = o.payment_method)
  OR (o.status = 'delivery_failed' AND ((o.payment_method = 'cod' AND o.payment_status = 'unpaid' AND p.paid_rows = 1 AND p.reversal_rows = 1)
                                     OR (o.payment_method = 'whish' AND o.payment_status = 'paid' AND p.paid_rows = 1 AND COALESCE(p.reversal_rows, 0) = 0)))
)
UNION ALL
SELECT 'payment amount <> order total', t.id::text, t.amount_cents || ' vs ' || o.total_cents
FROM payment_transactions t JOIN orders o ON o.id = t.order_id
WHERE (t.kind = 'payment' AND t.amount_cents <> o.total_cents) OR (t.kind = 'reversal' AND t.amount_cents <> -o.total_cents)
UNION ALL
SELECT 'order totals', o.id::text, o.subtotal_cents || '+' || o.delivery_fee_cents || '<>' || o.total_cents
FROM orders o WHERE o.subtotal_cents + o.delivery_fee_cents <> o.total_cents
   OR o.subtotal_cents <> (SELECT COALESCE(sum(line_total_cents), 0) FROM order_items i WHERE i.order_id = o.id)
UNION ALL
SELECT 'order without items', o.id::text, o.tracking_id FROM orders o WHERE NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id)
UNION ALL
SELECT 'order without notification', o.id::text, o.tracking_id FROM orders o
WHERE NOT EXISTS (SELECT 1 FROM admin_notifications n WHERE n.order_id = o.id) AND false -- notifications may be deleted by the Admin; informational only
UNION ALL
SELECT 'status history does not end at the order status', o.id::text, o.status || ' vs ' || h.to_status
FROM orders o JOIN LATERAL (SELECT to_status FROM order_status_history WHERE order_id = o.id ORDER BY created_at DESC, id DESC LIMIT 1) h ON true
WHERE h.to_status <> o.status
UNION ALL
-- Lines of a deleted Product (variant_id NULL) have no live stock: their movements left with the Variant.
SELECT 'dispatch stock movements <> dispatched quantity', o.id::text, o.status
FROM orders o
WHERE o.status IN ('out_for_delivery', 'delivery_failed')
  AND (SELECT COALESCE(-sum(quantity_change), 0) FROM stock_movements m WHERE m.order_id = o.id AND m.reason = 'order_dispatch')
   <> (SELECT COALESCE(sum(quantity), 0) FROM order_items i WHERE i.order_id = o.id AND i.variant_id IS NOT NULL)
UNION ALL
SELECT 'failed delivery without exact stock return', o.id::text, o.status
FROM orders o
WHERE (o.status <> 'delivery_failed' AND EXISTS (SELECT 1 FROM stock_movements m WHERE m.order_id = o.id AND m.reason = 'delivery_failed_return'))
   OR (o.status = 'delivery_failed' AND (SELECT COALESCE(sum(quantity_change), 0) FROM stock_movements m WHERE m.order_id = o.id AND m.reason = 'delivery_failed_return')
       <> (SELECT COALESCE(sum(quantity), 0) FROM order_items i WHERE i.order_id = o.id AND i.variant_id IS NOT NULL))
UNION ALL
SELECT 'stock movement history disagrees with On hand', v.id::text, v.stock || ' vs ' || l.stock_after
FROM product_variants v JOIN latest_movement l ON l.variant_id = v.id
WHERE COALESCE(v.stock, 0) <> l.stock_after
UNION ALL
SELECT 'negative available on an active variant', s.variant_id::text, s.on_hand || ' on hand, ' || s.reserved || ' reserved'
FROM variant_stock s JOIN product_variants v ON v.id = s.variant_id WHERE v.is_active AND s.on_hand < s.reserved
UNION ALL
SELECT 'active product not sellable', p.id::text, p.slug
FROM products p WHERE p.status = 'active' AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.is_active)
UNION ALL
SELECT 'email stuck processing past its lease', e.id::text, e.message_type || ' lease ' || e.lease_expires_at
FROM email_outbox e WHERE e.status = 'processing' AND e.lease_expires_at < now() - interval '10 minutes'
UNION ALL
SELECT 'info: failed emails', count(*)::text, string_agg(DISTINCT last_error_code, ',') FROM email_outbox WHERE status = 'failed' HAVING count(*) > 0
UNION ALL
SELECT 'info: pending emails', count(*)::text, min(next_attempt_at)::text FROM email_outbox WHERE status = 'pending' HAVING count(*) > 0
UNION ALL
SELECT 'info: unreferenced media files (orphaned uploads / replaced logos)', count(*)::text, pg_size_pretty(sum(byte_size)::bigint)
FROM media_files m
WHERE NOT EXISTS (SELECT 1 FROM product_media pm WHERE pm.media_file_id = m.id)
  AND NOT EXISTS (SELECT 1 FROM categories c WHERE c.image_file_id = m.id)
  AND NOT EXISTS (SELECT 1 FROM brands b WHERE b.logo_file_id = m.id)
  AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.image_file_id = m.id)
HAVING count(*) > 0
UNION ALL
SELECT 'info: expired admin sessions still stored', count(*)::text, '' FROM admin_sessions WHERE expires_at < now() HAVING count(*) > 0
ORDER BY 1, 2;
```
