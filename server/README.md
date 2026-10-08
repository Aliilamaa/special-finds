# Backend foundation

The API uses Node.js 22, Express and PostgreSQL through `pg`. It is intentionally limited to foundation infrastructure and `GET /api/v1/health`; the business schema starts in Step 1.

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

Migration files live in `server/db/migrations` and run in filename order. Applied names and SHA-256 checksums are stored in `schema_migrations`; applied files must never be edited. Schema tests truncate only the verified `_test` database and never reset development.

To inspect migration state without changing data, connect with the appropriate local role and query `schema_migrations`. Any future reset helper must first verify `current_database()` through the guards in `server/db/safety.js`; resets are limited to database names ending in `_dev` or `_test` and are always refused in production.
