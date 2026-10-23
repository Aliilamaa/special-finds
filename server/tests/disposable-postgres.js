import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import pg from 'pg'

// The official image, pinned by its index digest (published 2026-08-06). A local initdb is not used: on this
// Windows machine PostgreSQL 18.6's initdb crashes importing the system's collations.
const IMAGE = 'postgres:18.4@sha256:a02db8cac496f15b094798a38254f14d6e00741f709360e5e00bb6668ea31636'
export const OPERATOR = 'sf_operator'

async function docker(...args) {
  try {
    return (await promisify(execFile)('docker', args, { windowsHide: true, timeout: 300_000 })).stdout.trim()
  } catch (error) {
    throw new Error(`docker ${args[0]} failed; the disposable PostgreSQL tests need Docker Desktop running. ${error.stderr ?? error.message}`)
  }
}

/**
 * A throwaway PostgreSQL server for the tests that create roles and databases, so the local service and its
 * sf_dev/sf_test roles are never touched: a --rm container published only on 127.0.0.1 at a random port, with
 * passwords generated for this run. The operator mirrors Neon's database owner: LOGIN CREATEROLE CREATEDB, not a
 * superuser; the tests act only as the operator. stop() removes the container and its data.
 */
export async function startDisposablePostgres() {
  const passwords = { postgres: randomBytes(18).toString('base64url'), [OPERATOR]: randomBytes(18).toString('base64url') }
  const container = await docker('run', '--detach', '--rm', '--publish', '127.0.0.1::5432', '--env', `POSTGRES_PASSWORD=${passwords.postgres}`, IMAGE, '-c', 'fsync=off')
  const stop = () => docker('rm', '--force', container).then(() => {}, () => {})
  try {
    const port = (await docker('port', container, '5432/tcp')).split('\n')[0].split(':').at(-1)
    const url = (user, database = 'postgres', password = passwords[user]) => `postgresql://${user}:${encodeURIComponent(password)}@127.0.0.1:${port}/${database}`
    // The image initialises behind a socket-only server first; TCP answers once the real server is up.
    for (const deadline = Date.now() + 120_000; ; await new Promise((resolve) => setTimeout(resolve, 250))) {
      const client = new pg.Client({ connectionString: url('postgres') })
      try {
        await client.connect()
        await client.query(`CREATE ROLE ${OPERATOR} LOGIN CREATEROLE CREATEDB PASSWORD '${passwords[OPERATOR]}'`)
        break
      } catch (error) {
        if (Date.now() > deadline) throw error
      } finally {
        await client.end().catch(() => {})
      }
    }
    return { url, stop }
  } catch (error) {
    await stop()
    throw error
  }
}
