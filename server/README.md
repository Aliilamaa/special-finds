# Backend foundation

The API uses Node.js 22, Express and PostgreSQL through `pg`. It includes the health and Admin Auth foundations plus the Store Details and versioned Website Content data layer.

## Local PostgreSQL setup

1. Run `npm run db:setup` in an interactive local terminal.
2. When `psql` asks for the local `postgres` superuser password, type it directly at that prompt. Never put it in source, chat, `.env`, or command history.
3. The script then asks for hidden local passwords for `sf_dev` and `sf_test`, creates `special_finds_dev` and `special_finds_test`, and limits each role to its own database.
4. Copy `.env.example` to the ignored `.env` and `.env.test` files. Replace the placeholders locally. In `.env.test`, set `NODE_ENV=test`; keep `DATABASE_URL` pointed at `special_finds_dev` and `TEST_DATABASE_URL` pointed at `special_finds_test`.

## Commands

- `npm run server` starts the API using `.env`.
- `npm run server:dev` starts it in Node watch mode.
- `npm run db:migrate` applies forward-only SQL migrations to the configured development database.
- `npm run db:migrate:test` applies them to the isolated test database.
- `npm run test:server` runs Node's built-in tests using `.env.test` and the test database.
- `npm run test:schema` migrates the test database and verifies schema constraints against controlled synthetic rows.
- `npm run test:auth` verifies password, login, session, logout, origin and rate-limit behavior against the test database.
- `npm run test:store-content` verifies the protected Store Details and Website Content APIs and the public storefront DTO.
- `npm run test:media` verifies protected raw image uploads, Sharp processing, local storage cleanup and controlled public delivery.
- `npm run admin:create` interactively creates or explicitly updates an Admin; passwords are entered through hidden terminal prompts.

Migration files live in `server/db/migrations` and run in filename order. Applied names and SHA-256 checksums are stored in `schema_migrations`; applied files must never be edited. Schema tests truncate only the verified `_test` database and never reset development.

Admin sessions use an HttpOnly, SameSite=Strict cookie. Production uses the Secure `__Host-sf_admin` cookie; development and tests use `sf_admin` over local HTTP. All state changes require `APP_ORIGIN` in production. Missing Origin is accepted only in development/test for non-browser tools; a supplied Origin must always match.

To inspect migration state without changing data, connect with the appropriate local role and query `schema_migrations`. Any future reset helper must first verify `current_database()` through the guards in `server/db/safety.js`; resets are limited to database names ending in `_dev` or `_test` and are always refused in production.

## Local media storage

Set `MEDIA_DIR=server/uploads` and `MEDIA_BASE_URL=/media` in the ignored local environment files. Uploads use raw JPEG, PNG or WebP bytes at `POST /api/v1/admin/media`, with the informational original name in `X-File-Name`. Processed files are served only through their database-backed random key at `GET /media/:key`; `server/uploads/` is ignored by Git.

The local filesystem adapter is intended for development and the current deployment shape. `MediaService` depends only on storage operations, so a durable object-storage adapter can replace it when production hosting is finalized.

## Production

See [PRODUCTION.md](PRODUCTION.md) for the serving contract, required configuration, the setup checklist, backups and runbooks.
