import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

// The scheduled backup's wiring (server/PRODUCTION.md → Recovery → Automated daily backup). actionlint validates the
// syntax; these pin the decisions: which cron does what, that nothing runs on push or pull request, and that a disabled
// production backup fails visibly instead of silently skipping.
const workflow = (name) => readFile(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8')

test('the daily schedule: 23:15 UTC backs up, 05:45 UTC only verifies; manual runs keep their inputs', async () => {
  const text = await workflow('backup.yml')
  const triggers = /^on:\n([\s\S]*?)\n(?=\S)/m.exec(text)[1]
  assert.deepEqual([...triggers.matchAll(/- cron: '([^']+)'/g)].map((match) => match[1]), ['15 23 * * *', '45 5 * * *'])
  assert.deepEqual([...triggers.matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]), ['schedule', 'workflow_dispatch'], 'no push or pull_request trigger')
  // The verify cron in the mode expression must be the scheduled one, character for character.
  assert.match(text, /mode: \$\{\{ github\.event_name == 'schedule' && \(github\.event\.schedule == '45 5 \* \* \*' && 'verify' \|\| 'backup'\) \|\| inputs\.mode \}\}/)
})

test('staging is manual only; production needs the variable and main; otherwise a visible failure', async () => {
  const text = await workflow('backup.yml')
  const job = (name) => new RegExp(`^ {2}${name}:\\n([\\s\\S]*?)(?=^ {2}[a-z-]+:\\n|(?![\\s\\S]))`, 'm').exec(text)[1]
  assert.match(job('staging'), /if: github\.event_name == 'workflow_dispatch' && inputs\.environment == 'staging'/)
  assert.match(job('production'), /\(github\.event_name == 'schedule' \|\| inputs\.environment == 'production'\)\s+&& vars\.PRODUCTION_BACKUPS_ENABLED == 'true' && github\.ref == 'refs\/heads\/main'/)
  assert.match(job('production-not-active'), /\(github\.event_name == 'schedule' \|\| inputs\.environment == 'production'\)\s+&& \(vars\.PRODUCTION_BACKUPS_ENABLED != 'true' \|\| github\.ref != 'refs\/heads\/main'\)/)
  assert.match(job('production-not-active'), /exit 1/)
  assert.doesNotMatch(job('staging'), /PRODUCTION_/, 'staging never receives a production secret')
  assert.doesNotMatch(job('production'), /STAGING_/, 'production never receives a staging secret')
  assert.match(await workflow('backup-run.yml'), /^on:\n {2}workflow_call:/m)
})
