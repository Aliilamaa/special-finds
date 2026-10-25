import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { BUILD_ENVIRONMENTS, buildTarget, readWranglerConfig, renderHeaders } from './headers.js'

/**
 * Refuses a dist/ that was not built for this environment: its _headers must be exactly this environment's,
 * and no HTML or JS may name another environment's site or media origin (or the local dev origin). A deployment
 * (anything but `wrangler dev`, and never in tests) also refuses the reserved .invalid placeholders and, for staging
 * (Access on the whole host), missing Access settings. Production's Admin relies on the app's sign-in (2026-10-25).
 */
export async function checkDist(environment, { dist = 'dist', config = readWranglerConfig(), deployment = true } = {}) {
  const target = buildTarget(environment, config)
  const problems = []
  if (deployment && Object.values(target).some((origin) => new URL(origin).hostname.endsWith('.invalid'))) {
    problems.push(`${environment} still uses placeholder .invalid origins in wrangler.jsonc`)
  }
  // Without these staging's Access check fails closed (503 on every path): refuse to deploy that.
  const vars = environment === 'production' ? config.vars : config.env[environment].vars
  if (deployment && environment !== 'production' && (!vars.ACCESS_TEAM_DOMAIN?.trim() || !vars.ACCESS_AUD?.trim())) {
    problems.push(`${environment} has no ACCESS_TEAM_DOMAIN or ACCESS_AUD in wrangler.jsonc`)
  }
  if (await readFile(path.join(dist, '_headers'), 'utf8').catch(() => null) !== renderHeaders(target)) {
    problems.push(`${dist}/_headers is not the ${environment} headers`)
  }
  const own = Object.values(target)
  const foreign = [...BUILD_ENVIRONMENTS.filter((name) => name !== environment).flatMap((name) => Object.values(buildTarget(name, config))), 'http://localhost']
    .filter((origin) => !own.includes(origin))
  const files = await readdir(dist, { recursive: true })
  // Only a development build (import.meta.env.DEV) bundles the components preview.
  if (files.some((name) => path.basename(name).startsWith('ComponentPreviewPage'))) problems.push(`${dist} is a development build`)
  for (const file of files.filter((name) => /\.(html|js)$/.test(name))) {
    const text = await readFile(path.join(dist, file), 'utf8')
    for (const origin of foreign) if (text.includes(origin)) problems.push(`${file} contains ${origin}`)
  }
  return problems
}

const entry = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href
if (entry === import.meta.url) {
  const environment = process.argv[2]
  // Wrangler names its command; local `wrangler dev` builds with the same artifact checks but deploys nothing.
  checkDist(environment, { deployment: process.env.WRANGLER_COMMAND !== 'dev' }).then((problems) => {
    if (problems.length) {
      console.error(`Refusing to deploy ${environment}:\n- ${problems.join('\n- ')}`)
      process.exitCode = 1
    } else console.info(`dist/ is the ${environment} build.`)
  }, (error) => {
    console.error(`Refusing to deploy: ${error.message}`)
    process.exitCode = 1
  })
}
