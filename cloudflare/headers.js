import { readFileSync } from 'node:fs'
import { PRODUCTION_HOSTS } from '../shared/vocabulary.js'

const WRANGLER_CONFIG = new URL('../wrangler.jsonc', import.meta.url)
export const BUILD_ENVIRONMENTS = ['production', 'staging']

export const readWranglerConfig = () => JSON.parse(readFileSync(WRANGLER_CONFIG, 'utf8'))

/**
 * The site and media origins one wrangler environment's bundle and headers are built for ('production' is the
 * top level). There is no fallback: a missing or empty origin fails, and so does staging naming a production host.
 */
export function buildTarget(environment, config = readWranglerConfig()) {
  const vars = environment === 'production' ? config.vars : BUILD_ENVIRONMENTS.includes(environment) ? config.env?.[environment]?.vars : null
  if (!vars) throw new Error(`No build environment named ${environment} (expected ${BUILD_ENVIRONMENTS.join(' or ')}).`)
  const origin = (name) => {
    const value = vars[name]?.trim()
    if (!value || !URL.canParse(value) || new URL(value).protocol !== 'https:') throw new Error(`${name} for ${environment} must be an https URL in wrangler.jsonc.`)
    return new URL(value).origin
  }
  const target = { appOrigin: origin('APP_ORIGIN'), mediaOrigin: origin('R2_PUBLIC_BASE_URL') }
  if (environment !== 'production' && Object.values(target).some((value) => PRODUCTION_HOSTS.includes(new URL(value).hostname))) {
    throw new Error(`${environment} must not use a production origin.`)
  }
  return target
}

// Cloudflare Static Assets headers: CSP (media host and the realtime wss origin per environment), framing,
// referrer and permissions policy, immutable hashed assets, and a revalidated index.html.
export const renderHeaders = ({ appOrigin, mediaOrigin }) => `/*
  Content-Security-Policy: default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' ${mediaOrigin} data: blob:; connect-src 'self' wss://${new URL(appOrigin).host}; upgrade-insecure-requests
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
  Permissions-Policy: camera=(), geolocation=(), microphone=(), payment=(), usb=()

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/index.html
  Cache-Control: no-cache
`
