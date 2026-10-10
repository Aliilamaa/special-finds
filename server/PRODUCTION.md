# Production operations

How Special Finds runs in production, what still has to be chosen, and what to do when something breaks. Nothing here has been applied yet. No real hostnames, keys or passwords belong in this file.

## Serving contract

One public HTTPS origin (`APP_ORIGIN`). Browsers talk to it only, and the app makes every call same-origin (`/api/v1/...`, `/media/...`, `wss://<host>/api/v1/admin/realtime`).

| Path | Goes to | Notes |
| --- | --- | --- |
| `/api/*` | Node (`npm start`) | Includes the WebSocket upgrade on `/api/v1/admin/realtime`. Pass `Upgrade`/`Connection` through. Never cache: the API sends `Cache-Control: no-store`. |
| `/media/*` | Node | Public product images, `Cache-Control: public, max-age=31536000, immutable`. |
| `/assets/*` | `dist/assets` (static) | Hashed files, cache for a year. |
| everything else | `dist/index.html` | SPA fallback, `no-cache`. Never return it for `/api` or `/media`. |

TLS ends at the proxy or Cloudflare. Set `TRUST_PROXY` to the number of proxies between the client and Node. Express then takes the client address from `X-Forwarded-For` exactly that many hops back, so a client can never choose its own rate-limit identity. `Forwarded` is ignored.

The API's own headers (`nosniff`, `no-referrer`, `X-Frame-Options: DENY`, and a deny-all CSP on JSON) are set by Node. The HTML shell's headers, including a page CSP, belong to whatever serves `dist/` and are decided with hosting. A page CSP needs `connect-src 'self'` (and `wss:` for the same host), `img-src 'self' data: blob:` for upload previews, and the Google Fonts origins actually used.

## Configuration

`.env.example` lists every variable. Production refuses to start, and prints only the name of the bad setting, unless it has:

- `NODE_ENV=production` and an `https://` `APP_ORIGIN` with no path, credentials, query or fragment.
- `DATABASE_URL`: the database name must not end in `_dev`/`_test`. A remote host needs `?sslmode=verify-full` (or `require`/`verify-ca`).
- `TRUST_PROXY`: an explicit hop count, `0` to `5`.
- `MEDIA_STORAGE=local` with an absolute `MEDIA_DIR` on persistent disk.
- `EMAIL_DELIVERY=resend` with `RESEND_API_KEY` and `RESEND_FROM_EMAIL`, or `EMAIL_DELIVERY=disabled`. Disabled is allowed, logs a warning, and leaves Order emails pending.

Secrets (`DATABASE_URL`, `RESEND_API_KEY`) live only in the host's secret store. Never prefix them with `VITE_`: anything `VITE_*` ships to every browser. The frontend build reads no `.env` file.

## Commands

1. `npm ci`, then `npm run build`: produces `dist/`.
2. `npm run db:migrate`: run before the new version takes traffic. It exits non-zero on failure, which must stop the deploy. A second run applies 0 migrations. An advisory lock stops parallel runs racing.
3. `npm start`: the API. Stop it with SIGTERM: realtime sockets close (1001), in-flight email sends finish, connections drain for up to 10 s, then the pool closes.
4. `npm run admin:create`: the only way to create an Admin. It is interactive with hidden password prompts, and there is no default account.

Health: `GET /api/v1/health/live` checks the process only. `GET /api/v1/health` is readiness and checks PostgreSQL. Both return only a status.

## Production setup checklist

- [ ] Choose backend hosting. Record its proxy topology and set `TRUST_PROXY`.
- [ ] Choose PostgreSQL hosting with automated backups and point-in-time restore. Set retention. Get a TLS connection string.
- [ ] Choose media storage: a persistent disk mounted at an absolute `MEDIA_DIR` and backed up, or an object-storage adapter (not built yet).
- [ ] Resend: create an API key and add the sending domain.
- [ ] Cloudflare: add Resend's DNS records and wait until Resend shows the domain verified. Set `RESEND_FROM_EMAIL` to an address on it.
- [ ] Put all variables in the host's secret store. Check them against `.env.example`.
- [ ] `npm run build`, then `npm run db:migrate`, then `npm start`.
- [ ] `npm run admin:create` for the owner account.
- [ ] Check that `/api/v1/health/live` and `/api/v1/health` return 200.
- [ ] Sign in and confirm the bell connects: one `wss://…/api/v1/admin/realtime` socket in DevTools.
- [ ] Upload a product image, restart or redeploy the app, and confirm the image is still served.
- [ ] Place a test Order and confirm the email arrives and the outbox row shows Sent.

## Cloudflare (later, once hosting exists)

- DNS record for the site pointing at the host, proxied.
- SSL/TLS mode Full (strict).
- WebSockets on.
- Resend's DNS records (SPF/DKIM/return-path) exactly as Resend shows them.
- No cache rule for `/api/*`, and no "cache everything" rule covering it.
- Count Cloudflare as a hop in `TRUST_PROXY`, plus any host load balancer.

## Backups

- Automated daily database backups with point-in-time recovery if the provider offers it. Write the retention down.
- Do a restore drill into a scratch database before launch, then on a schedule.
- With local media, back up `MEDIA_DIR` together with the database, because media rows point at files by key.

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

- Images must survive restarts, deploys and host replacement. A local `MEDIA_DIR` must be a persistent volume, never the app's working directory.
- If storage fails during an upload, the upload returns an error and nothing is recorded. Existing products are unaffected.

## Known limits

- The login and Track Order rate limits are in memory, per process. They are correct for one API instance. Several instances each keep their own counts, so the effective limit multiplies; use a shared store such as Redis before scaling out.
- The realtime socket registry and the email dispatcher also run per process. Several processes are safe (claims are database-locked) but each holds its own sockets.
