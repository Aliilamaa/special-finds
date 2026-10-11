# Production operations

How Special Finds runs in production, what still has to be chosen, and what to do when something breaks. Nothing here has been applied yet. No real hostnames, keys or passwords belong in this file.

## Serving contract

The application uses one HTTPS origin (`APP_ORIGIN`) for API and WebSocket traffic. Public media is delivered from the configured R2 custom domain (`R2_PUBLIC_BASE_URL`).

| Path | Goes to | Notes |
| --- | --- | --- |
| `/api/*` | Node (`npm start`) | Includes the WebSocket upgrade on `/api/v1/admin/realtime`. Pass `Upgrade`/`Connection` through. Never cache: the API sends `Cache-Control: no-store`. |
| `https://media.specialfindslb.com/*` | Cloudflare R2 custom domain | Public Product, Category, and Brand images with immutable one-year caching. |
| `/media/*` | Node (local mode only) | Development/test compatibility for database-backed local media. |
| `/assets/*` | `dist/assets` (static) | Hashed files, cache for a year. |
| everything else | `dist/index.html` | SPA fallback, `no-cache`. Never return it for `/api` or `/media`. |

TLS ends at the proxy or Cloudflare. Set `TRUST_PROXY` to the number of proxies between the client and Node. Express then takes the client address from `X-Forwarded-For` exactly that many hops back, so a client can never choose its own rate-limit identity. `Forwarded` is ignored.

The API's own headers (`nosniff`, `no-referrer`, `X-Frame-Options: DENY`, and a deny-all CSP on JSON) are set by Node. The HTML shell's headers, including a page CSP, belong to whatever serves `dist/` and are decided with hosting. A page CSP needs `connect-src 'self'` (and `wss:` for the same host), `img-src 'self' https://media.specialfindslb.com data: blob:` for public media and upload previews, and the Google Fonts origins actually used.

## Configuration

`.env.example` lists every variable. Production refuses to start, and prints only the name of the bad setting, unless it has:

- `NODE_ENV=production` and an `https://` `APP_ORIGIN` with no path, credentials, query or fragment.
- `DATABASE_URL`: the database name must not end in `_dev`/`_test`. A remote host needs `?sslmode=verify-full` (or `require`/`verify-ca`).
- `TRUST_PROXY`: an explicit hop count, `0` to `5`.
- `MEDIA_STORAGE=r2` with `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, and `R2_PUBLIC_BASE_URL`.
- The production bucket is `special-finds-media`, and `R2_PUBLIC_BASE_URL` is the HTTPS custom media domain with no credentials, query, or fragment.
- `MEDIA_STORAGE=local` remains available for development/test; production local mode requires an absolute `MEDIA_DIR` on persistent disk.
- `EMAIL_DELIVERY=resend` with `RESEND_API_KEY` and `RESEND_FROM_EMAIL`, or `EMAIL_DELIVERY=disabled`. Disabled is allowed, logs a warning, and leaves Order emails pending.

Secrets (`DATABASE_URL`, `RESEND_API_KEY`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`) live only in Cloudflare secret/runtime configuration. Never put R2 credentials in Git or the browser, and never prefix them with `VITE_`: anything `VITE_*` ships to every browser. The frontend build reads no `.env` file.

## Commands

1. `npm ci`, then `npm run build`: produces `dist/`.
2. `npm run db:migrate`: run before the new version takes traffic. It exits non-zero on failure, which must stop the deploy. A second run applies 0 migrations. An advisory lock stops parallel runs racing.
3. `npm start`: the API. Stop it with SIGTERM: realtime sockets close (1001), in-flight email sends finish, connections drain for up to 10 s, then the pool closes.
4. `npm run admin:create`: the only way to create an Admin. It is interactive with hidden password prompts, and there is no default account.

Health: `GET /api/v1/health/live` checks the process only. `GET /api/v1/health` is readiness and checks PostgreSQL. Both return only a status.

## Production setup checklist

- [ ] Choose backend hosting. Record its proxy topology and set `TRUST_PROXY`.
- [ ] Choose PostgreSQL hosting with automated backups and point-in-time restore. Set retention. Get a TLS connection string.
- [x] Media storage: Cloudflare R2 bucket `special-finds-media` through its S3-compatible API.
- [ ] Attach `media.specialfindslb.com` as the bucket's custom domain, then set `R2_PUBLIC_BASE_URL=https://media.specialfindslb.com`. Do not use `r2.dev` for production.
- [ ] Resend: create an API key and add the sending domain.
- [ ] Cloudflare: add Resend's DNS records and wait until Resend shows the domain verified. Set `RESEND_FROM_EMAIL` to an address on it.
- [ ] Put all variables in the host's secret store. Check them against `.env.example`.
- [ ] `npm run build`, then `npm run db:migrate`, then `npm start`.
- [ ] `npm run admin:create` for the owner account.
- [ ] Check that `/api/v1/health/live` and `/api/v1/health` return 200.
- [ ] Sign in and confirm the bell connects: one `wss://…/api/v1/admin/realtime` socket in DevTools.
- [ ] Upload Product, Category, and Brand images, restart or redeploy the app, and confirm their DTO URLs use the custom media domain and remain available.
- [ ] Place a test Order and confirm the email arrives and the outbox row shows Sent.

## Cloudflare (later, once hosting exists)

- DNS record for the site pointing at the host, proxied.
- SSL/TLS mode Full (strict).
- WebSockets on.
- Resend's DNS records (SPF/DKIM/return-path) exactly as Resend shows them.
- No cache rule for `/api/*`, and no "cache everything" rule covering it. R2 object metadata already marks opaque media keys as immutable for one year.
- Count Cloudflare as a hop in `TRUST_PROXY`, plus any host load balancer.

## Backups

- Automated daily database backups with point-in-time recovery if the provider offers it. Write the retention down.
- Do a restore drill into a scratch database before launch, then on a schedule.
- Back up the R2 bucket together with PostgreSQL because media rows contain R2 object keys. A database restore and bucket restore must describe the same point in the media lifecycle.

## Runbooks

**Database restore**

1. Take the app out of rotation so nothing writes.
2. Restore the backup or point in time.
3. Run `npm run db:migrate` and expect 0 applied.
4. Check that `GET /api/v1/health` returns 200.
5. In Admin, spot-check recent Orders, Inventory (on hand, reserved, available) and Revenue.
6. Put the app back in rotation.

**Email (Resend)**

- Orders never depend on email. If Resend is down or misconfigured, Checkout still succeeds and messages stay Pending (retried up to 5 times with backoff) or become Failed.
- Investigate with the outbox's safe codes, shown as the Admin drawer's email status:
  - `resend_unauthorized`: the key is wrong or revoked.
  - `resend_sender_rejected`: the domain or sender is unverified.
  - `resend_rate_limited` / `resend_quota_exceeded`: plan limits.
  - `resend_unavailable` / `resend_unreachable` / `transport_timeout`: transient.
- Don't hand-edit `email_outbox` rows. Failed messages are not resent automatically, and there is no resend feature yet.
- Delivery is at-least-once. The outbox key goes to Resend as `Idempotency-Key`, which removes duplicates within Resend's 24-hour window.

**Realtime bell**

- The bell is always correct over HTTP: the socket only says "refetch". No Order or notification is lost while it is down.
- If the bell never updates live: check that the proxy forwards `Upgrade` on `/api/v1/admin/realtime`, that Cloudflare WebSockets are on, and that `APP_ORIGIN` matches the browser origin exactly. A 403 on the upgrade means an Origin mismatch; a 401 means no valid session.

**Media**

- Production images live in R2 and are delivered through `R2_PUBLIC_BASE_URL`; the S3 endpoint and credentials are never public URLs.
- Uploads remain Admin browser -> protected API -> R2. There are no browser credentials, presigned uploads, or upload CORS requirements.
- If storage fails during an upload, the upload returns an error and nothing is recorded. Existing products are unaffected.
- The API writes the object before inserting its database row. If the insert fails it deletes the object. If that cleanup delete also fails, a safe `media_cleanup_failed` event is logged and an unreferenced object can remain; there is no automated orphan sweeper yet.

## Known limits

- The login and Track Order rate limits are in memory, per process. They are correct for one API instance. Several instances each keep their own counts, so the effective limit multiplies; use a shared store such as Redis before scaling out.
- The realtime socket registry and the email dispatcher also run per process. Several processes are safe (claims are database-locked) but each holds its own sockets.
