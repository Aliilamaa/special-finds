import { readFile } from 'node:fs/promises'

// Integrity SQL (security sweep B6.3, T-K01; reused after abuse tests in WP8): integrity.sql is the single read-only
// definition, also pasted into the Neon SQL Editor by the runbook. Each row is (check, ref, detail); `info:` rows are
// observations, every other row a problem.
const SQL = readFile(new URL('./integrity.sql', import.meta.url), 'utf8')

/** { problems: { check: [refs] }, info: { check: detail } }; `problems` is {} when clean. Refs ascend numerically. */
export async function integrityReport(db) {
  const report = { problems: {}, info: {} }
  for (const row of (await db.query(await SQL)).rows) {
    if (row.check.startsWith('info: ')) report.info[row.check.slice(6)] = `${row.ref}${row.detail ? ` (${row.detail})` : ''}`
    else (report.problems[row.check] ??= []).push(row.ref)
  }
  for (const refs of Object.values(report.problems)) refs.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  return report
}

export const integrityProblems = async (db) => (await integrityReport(db)).problems
